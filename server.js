import http from 'http';
import { Server } from 'socket.io';
import dotenv from 'dotenv';
import mongoose from 'mongoose';
import app from './src/app.js';
import connectDB from './src/config/database.js';
import { connectRedis } from './src/config/redis.js';
import { validateEnvironment } from './src/config/environment.js';
import logger from './src/utils/logger.js';
import trackingSocketHandler from './src/sockets/tracking.socket.js';
import notificationSocketHandler from './src/sockets/notification.socket.js';
import chatSocketHandler from './src/sockets/chat.socket.js';
import NotificationService from './src/services/notification.service.js';
import ChatService from './src/services/chat.service.js';
import EwayBillExpiryJob from './src/jobs/ewayBillExpiry.job.js';
import FreightTigerSyncJob from './src/jobs/freighttigerSync.job.js';

// Load environment variables from backend/.env
dotenv.config();

// Validate environment variables
validateEnvironment();

// Environment variables
const PORT = process.env.PORT || 5000;
const NODE_ENV = process.env.NODE_ENV || 'development';

// Create HTTP server
const server = http.createServer(app);
logger.info('Server instance created');

// Initialize Socket.io
const io = new Server(server, {
  cors: {
    origin: process.env.ALLOWED_ORIGINS?.split(',') || ['http://localhost:3000'],
    credentials: true
  },
  transports: ['websocket', 'polling']
});

// Socket.io namespaces
const trackingNamespace = io.of('/tracking');
const notificationNamespace = io.of('/notifications');
const chatNamespace = io.of('/chat');

// Socket handlers
trackingSocketHandler(trackingNamespace);
notificationSocketHandler(notificationNamespace);
chatSocketHandler(chatNamespace);

// Initialize services with Socket.io for real-time emission
NotificationService.setIO(io);
ChatService.setIO(io);

// Make io accessible to routes
app.set('io', io);

// Graceful shutdown
const gracefulShutdown = async (signal) => {
  logger.info(`${signal} received. Starting graceful shutdown...`);
  
  // Close server
  server.close(async () => {
    logger.info('HTTP server closed');
    
    try {
      // Close database connections
      if (mongoose.connection?.readyState === 1) {
        await mongoose.connection.close();
        logger.info('MongoDB connection closed');
      }
      
      // Close Redis connection
      if (redisClient?.isOpen) await redisClient.quit();
      
      process.exit(0);
    } catch (error) {
      logger.error('Error during shutdown:', error);
      process.exit(1);
    }
  });
  
  // Force shutdown after 10 seconds
  setTimeout(() => {
    logger.error('Forced shutdown after timeout');
    process.exit(1);
  }, 10000);
};

// Shutdown handlers
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));

// Unhandled rejection handler
process.on('unhandledRejection', (reason, promise) => {
  logger.error('Unhandled Rejection at:', promise, 'reason:', reason);
  gracefulShutdown('UNHANDLED_REJECTION');
});

// Uncaught exception handler
process.on('uncaughtException', (error) => {
  logger.error('Uncaught Exception:', error);
  gracefulShutdown('UNCAUGHT_EXCEPTION');
});

let redisClient;

// Start server
const startServer = async () => {
  try {
    // Connect to MongoDB
    await connectDB();
    logger.info('MongoDB connected successfully');
    
    // Connect to Redis (optional)
    try {
      redisClient = await connectRedis();
      if (redisClient) logger.info('Redis connected successfully');
    } catch (redisErr) {
      logger.warn(`Redis connection skipped: ${redisErr.message || redisErr}`);
    }
    
    // Initialize cron jobs after database connection
    try {
      EwayBillExpiryJob.start();
      logger.info('E-way Bill expiry alert job initialized');
    } catch (cronError) {
      logger.error('Failed to initialize E-way Bill expiry job:', cronError);
      // Don't crash the server if cron job fails to initialize
    }
    try {
      FreightTigerSyncJob.start(trackingNamespace);
    } catch (cronError) {
      logger.error('Failed to initialize FreightTiger sync job:', cronError);
    }
    
    // Start HTTP server
    server.listen(PORT, () => {
      logger.info(`Server running in ${NODE_ENV} mode on port ${PORT}`);
      logger.info(`API available at http://localhost:${PORT}/api/v1`);
      logger.info(`WebSocket tracking available at ws://localhost:${PORT}/tracking`);
      logger.info(`WebSocket notifications available at ws://localhost:${PORT}/notifications`);
      logger.info(`WebSocket chat available at ws://localhost:${PORT}/chat`);
    });
  } catch (error) {
    logger.error('Failed to start server:', error);
    process.exit(1);
  }
};

startServer();
