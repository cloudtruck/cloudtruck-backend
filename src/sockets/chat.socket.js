import mongoose from 'mongoose';
import logger from '../utils/logger.js';
import ChatService from '../services/chat.service.js';
import Conversation from '../models/conversation.model.js';
import { authenticateSocket } from '../utils/socketAuth.js';

const isValidObjectId = (value) => mongoose.Types.ObjectId.isValid(String(value || ''));

/**
 * Chat WebSocket Handler
 * Namespace: /chat
 */
export default function chatSocketHandler(io) {
  io.use(authenticateSocket);

  io.on('connection', (socket) => {
    const userId = socket.user.id;
    const role = socket.user.role;

    logger.info('Client connected to chat namespace:', { socketId: socket.id, userId, role });

    /**
     * Join a conversation room
     * Event: conversation:join
     * Payload: { conversationId }
     */
    socket.on('conversation:join', async (payload = {}) => {
      try {
        const { conversationId } = payload || {};

        if (!isValidObjectId(conversationId)) {
          return socket.emit('error', { message: 'Invalid conversationId' });
        }

        const conversation = await Conversation.findOne({
          _id: conversationId,
          isDeleted: false,
        });

        if (!conversation) {
          return socket.emit('error', { message: 'Conversation not found' });
        }

        const isStaff = ['staff', 'internal', 'super-admin'].includes(role);
        const isParticipant = isStaff || conversation.participants.some(
          (p) => p.toString() === userId
        );

        if (!isParticipant) {
          return socket.emit('error', { message: 'Not a participant' });
        }

        socket.join(`conversation:${conversationId}`);
        socket.emit('conversation:joined', { conversationId });

        logger.info('User joined conversation room:', { userId, conversationId });
      } catch (err) {
        logger.error('Error joining conversation:', err);
        socket.emit('error', { message: 'Failed to join conversation' });
      }
    });

    /**
     * Send a message via socket
     * Event: message:send
     * Payload: { conversationId, text, attachments? }
     */
    socket.on('message:send', async (payload = {}) => {
      try {
        const { conversationId, text, attachments } = payload || {};

        if (!isValidObjectId(conversationId)) {
          return socket.emit('error', { message: 'Invalid conversationId' });
        }

        await ChatService.sendMessage(
          conversationId,
          userId,
          role,
          { text, attachments },
          io
        );
      } catch (err) {
        logger.error('Error sending message via socket:', err);
        socket.emit('error', { message: err.message || 'Failed to send message' });
      }
    });

    /**
     * Typing started
     * Event: typing:start
     * Payload: { conversationId }
     */
    socket.on('typing:start', async (payload = {}) => {
      try {
        const { conversationId } = payload || {};

        if (!isValidObjectId(conversationId)) {
          return;
        }

        if (!socket.rooms.has(`conversation:${conversationId}`)) {
          return socket.emit('error', { message: 'Join the conversation before typing' });
        }

        const conversation = await Conversation.findOne({
          _id: conversationId,
          isDeleted: false,
          $or: [
            { participants: socket.user._id },
            ...( ['staff', 'internal', 'super-admin'].includes(role)
              ? [{ _id: conversationId }]
              : [])
          ]
        }).select('_id participants').lean();

        if (!conversation) {
          return socket.emit('error', { message: 'Not a participant' });
        }

        const isStaff = ['staff', 'internal', 'super-admin'].includes(role);
        const isParticipant = isStaff || (conversation.participants || []).some(
          (p) => p.toString() === userId
        );

        if (!isParticipant) {
          return socket.emit('error', { message: 'Not a participant' });
        }

        socket.to(`conversation:${conversationId}`).emit('user:typing', {
          userId,
          name: socket.user.name || '',
          typing: true,
        });
      } catch (err) {
        logger.error('Error handling typing:start:', err);
        socket.emit('error', { message: 'Failed to emit typing status' });
      }
    });

    /**
     * Typing stopped
     * Event: typing:stop
     * Payload: { conversationId }
     */
    socket.on('typing:stop', async (payload = {}) => {
      try {
        const { conversationId } = payload || {};

        if (!isValidObjectId(conversationId)) {
          return;
        }

        if (!socket.rooms.has(`conversation:${conversationId}`)) {
          return socket.emit('error', { message: 'Join the conversation before typing' });
        }

        const conversation = await Conversation.findOne({
          _id: conversationId,
          isDeleted: false
        }).select('_id participants').lean();

        if (!conversation) {
          return socket.emit('error', { message: 'Not a participant' });
        }

        const isStaff = ['staff', 'internal', 'super-admin'].includes(role);
        const isParticipant = isStaff || (conversation.participants || []).some(
          (p) => p.toString() === userId
        );

        if (!isParticipant) {
          return socket.emit('error', { message: 'Not a participant' });
        }

        socket.to(`conversation:${conversationId}`).emit('user:typing', {
          userId,
          name: socket.user.name || '',
          typing: false,
        });
      } catch (err) {
        logger.error('Error handling typing:stop:', err);
        socket.emit('error', { message: 'Failed to emit typing status' });
      }
    });

    /**
     * Mark conversation as read
     * Event: message:read
     * Payload: { conversationId }
     */
    socket.on('message:read', async (payload = {}) => {
      try {
        const { conversationId } = payload || {};

        if (!isValidObjectId(conversationId)) {
          return socket.emit('error', { message: 'Invalid conversationId' });
        }

        await ChatService.markAsRead(conversationId, userId);
        socket.emit('conversation:read:ack', { conversationId });
      } catch (err) {
        logger.error('Error marking messages as read:', err);
        socket.emit('error', { message: 'Failed to mark as read' });
      }
    });

    /**
     * Disconnect handler
     */
    socket.on('disconnect', (reason) => {
      logger.info('Client disconnected from chat namespace:', {
        socketId: socket.id,
        userId,
        reason,
      });
    });

    socket.on('error', (error) => {
      logger.error('Chat socket error:', { socketId: socket.id, error });
    });
  });

  logger.info('Chat WebSocket handler initialized');
}
