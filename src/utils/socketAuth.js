import jwt from 'jsonwebtoken';
import User from '../models/user.model.js';

const getSocketToken = (socket) =>
  socket.handshake?.auth?.token || socket.handshake?.headers?.['x-auth-token'];

/**
 * Socket.IO auth middleware.
 * Verifies JWT and loads the User with the same status semantics as verifyJWT.
 */
export const authenticateSocket = async (socket, next) => {
  const token = getSocketToken(socket);

  if (!token) {
    return next(new Error('Authentication error: Token missing'));
  }

  try {
    const decoded = jwt.verify(token, process.env.ACCESS_TOKEN_SECRET);
    const user = await User.findById(decoded._id).select('-password');

    if (!user) {
      return next(new Error('Authentication error: Invalid token - User not found'));
    }

    if (user.isDeleted) {
      return next(new Error('Authentication error: User account has been deleted'));
    }

    if (user.status === 'blocked') {
      return next(new Error('Authentication error: Account blocked - Please contact support'));
    }

    if (user.status === 'inactive') {
      return next(new Error('Authentication error: Account inactive - Please contact support'));
    }

    if (user.isLocked) {
      return next(new Error('Authentication error: Account locked due to multiple failed login attempts'));
    }

    socket.user = user;
    socket.user.id = user._id.toString();
    return next();
  } catch (error) {
    if (error.name === 'JsonWebTokenError') {
      return next(new Error('Authentication error: Invalid token'));
    }
    if (error.name === 'TokenExpiredError') {
      return next(new Error('Authentication error: Token expired'));
    }
    return next(new Error('Authentication error: Authentication failed'));
  }
};

export default authenticateSocket;
