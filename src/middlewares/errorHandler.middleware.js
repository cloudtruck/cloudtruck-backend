import ApiError from '../utils/ApiError.js';
import logger from '../utils/logger.js';

/**
 * Global Error Handler Middleware
 * Must be the last middleware in the chain
 */
const errorHandler = (err, req, res, next) => {
  let error = err;

  // Unique-index violation (e.g. a concurrent create): 409, not a 500.
  if (error?.code === 11000 && !(error instanceof ApiError)) {
    const fields = Object.keys(error.keyPattern || {}).join(', ') || 'value';
    error = new ApiError(409, `Duplicate ${fields}: already registered`);
  }

  // If error is not an instance of ApiError, convert it
  if (!(error instanceof ApiError)) {
    const statusCode = error.statusCode || 500;
    const message = error.message || 'Internal Server Error';
    error = new ApiError(statusCode, message, [], error.stack);
  }

  // Log error
  if (error.statusCode >= 500) {
    logger.error('Server Error:', {
      message: error.message,
      stack: error.stack,
      url: req.originalUrl,
      method: req.method,
      ip: req.ip
    });
  } else {
    logger.warn('Client Error:', {
      message: error.message,
      url: req.originalUrl,
      method: req.method,
      statusCode: error.statusCode
    });
  }

  // Prepare response
  const response = {
    success: false,
    message: error.message,
    ...(error.errors && error.errors.length > 0 && { errors: error.errors })
  };

  // Include stack trace in development
  if (process.env.NODE_ENV === 'development') {
    response.stack = error.stack;
  }

  return res.status(error.statusCode).json(response);
};

export default errorHandler;
