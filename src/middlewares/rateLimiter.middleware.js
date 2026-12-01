import rateLimit from 'express-rate-limit';
import { RedisStore } from 'rate-limit-redis';
import redisClient from '../config/redis.js';
import ApiError from '../utils/ApiError.js';
import jwt from 'jsonwebtoken';
import { normalizePhone } from '../utils/phone.js';

/**
 * Custom key generator for rate limiter
 * Uses user ID if authenticated, otherwise IP address
 */
const keyGenerator = (req) => {
  // Try to get user from token if not already present
  if (!req.user && req.headers.authorization) {
    try {
      const token = req.headers.authorization.split(' ')[1];
      const decoded = jwt.decode(token);
      if (decoded && decoded._id) {
        return `user:${decoded._id}`;
      }
    } catch (err) {
      // Ignore errors in decoding
    }
  }

  // Use user ID if authenticated
  if (req.user && req.user._id) {
    return `user:${req.user._id}`;
  }
  // Fall back to IP address
  return req.ip || req.connection.remoteAddress;
};

/**
 * Check if user is admin or staff
 */
const isAdminOrStaff = (req) => {
  // If req.user is already populated
  if (req.user) {
    const role = req.user.role?.toLowerCase();
    return ['admin', 'super-admin', 'staff', 'operations'].includes(role);
  }

  // Check token if not populated
  if (req.headers.authorization) {
    try {
      const token = req.headers.authorization.split(' ')[1];
      const decoded = jwt.decode(token);
      if (decoded && decoded.role) {
        const role = decoded.role.toLowerCase();
        return ['admin', 'super-admin', 'staff', 'operations'].includes(role);
      }
    } catch (err) {
      // Ignore
    }
  }

  return false;
};

/**
 * Custom handler for rate limit exceeded
 */
const handler = (req, res) => {
  throw new ApiError(
    429, 
    'Too many requests from this IP/user, please try again later'
  );
};

/**
 * Builds a 429 handler with an OTP-specific message and retry timing.
 */
const otpRateLimitHandler = (message) => (req) => {
  const resetTime = req.rateLimit?.resetTime;
  const resetMs = resetTime ? new Date(resetTime).getTime() - Date.now() : NaN;
  const retry = Number.isFinite(resetMs)
    ? ` Try again in ${Math.max(1, Math.ceil(resetMs / 60000))} minute(s).`
    : '';
  throw new ApiError(429, `${message}${retry}`);
};

/**
 * Helper to create Redis store if available
 */
const createRedisStore = (prefix) => {
  try {
    if (redisClient && redisClient.isOpen) {
      return new RedisStore({
        sendCommand: (...args) => redisClient.sendCommand(args),
        prefix,
      });
    }
  } catch (error) {
    console.warn(`Redis store not available for rate limiting (${prefix}), using memory store`);
  }
  return undefined;
};

/**
 * Global Rate Limiter
 * Applies to all routes
 * Limits: 
 * - Admin/Staff: 1000 requests per 15 minutes
 * - Regular users: 200 requests per 15 minutes
 */
export const globalLimiter = rateLimit({
  windowMs: process.env.RATE_LIMIT_WINDOW_MS | 15 * 60 * 1000, // 15 minutes
  max: async (req) => {
    // Higher limits for admin/staff users
    if (isAdminOrStaff(req)) {
      return parseInt(process.env.ADMIN_RATE_LIMIT) || 1000;
    }
    // Standard limits for regular users
    return parseInt(process.env.GLOBAL_RATE_LIMIT) || 200;
  },
  message: 'Too many requests from this IP, please try again later',
  standardHeaders: true, // Return rate limit info in `RateLimit-*` headers
  legacyHeaders: false, // Disable `X-RateLimit-*` headers
  keyGenerator,
  handler,
  skip: (req) => {
    // Skip rate limiting for health check endpoint
    return req.path === '/health' || req.path === '/api/v1/health';
  },
  store: createRedisStore('rl:global:')
});

/**
 * Auth Rate Limiter
 * For login, register, OTP endpoints
 * Stricter limits to prevent brute force attacks
 * Limits: 5 requests per 15 minutes per IP
 */
export const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 5, // Limit each IP to 5 login requests per windowMs
  message: 'Too many authentication attempts, please try again later',
  skipSuccessfulRequests: false, // Count all requests, even successful ones
  keyGenerator: (req) => req.ip || req.connection.remoteAddress,
  handler,
  store: createRedisStore('rl:auth:')
});

/**
 * OTP Rate Limiter
 * For OTP generation endpoints
 * Very strict to prevent SMS bombing
 * Limits: 3 requests per hour per phone number
 */
const otpPhoneKey = (prefix) => (req) => {
  const phone = normalizePhone(req.body?.phone || req.query?.phone);
  return phone ? `${prefix}${phone}` : (req.ip || req.connection.remoteAddress);
};

const envInt = (name, fallback) => {
  const n = parseInt(process.env[name], 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

export const otpLimiter = rateLimit({
  windowMs: envInt('OTP_SEND_WINDOW_MS', 60 * 60 * 1000), // default 1 hour
  limit: () => envInt('OTP_SEND_LIMIT', 3), // default 3 per window, read per request
  message: 'Too many OTP requests for this phone number, please try again later',
  keyGenerator: otpPhoneKey('otp:send:'),
  handler: otpRateLimitHandler('Too many OTP requests for this number. Please try again later.'),
  store: createRedisStore('rl:otp:')
});

/**
 * OTP Verify Rate Limiter
 * Limits: 5 verify attempts per 15 minutes per phone number
 */
export const otpVerifyLimiter = rateLimit({
  windowMs: envInt('OTP_VERIFY_WINDOW_MS', 15 * 60 * 1000), // default 15 minutes
  limit: () => envInt('OTP_VERIFY_LIMIT', 5), // default 5 per window, read per request
  message: 'Too many OTP verification attempts for this phone number, please try again later',
  keyGenerator: otpPhoneKey('otp:verify:'),
  handler: otpRateLimitHandler('Too many incorrect attempts. Please try again in a few minutes.'),
  store: createRedisStore('rl:otp-verify:')
});

/**
 * File Upload Rate Limiter
 * For document/image upload endpoints
 * Moderate limits to prevent storage abuse
 * Limits:
 * - Admin/Staff: 100 uploads per hour
 * - Regular users: 20 uploads per hour
 */
export const uploadLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: async (req) => {
    // Higher limits for admin/staff users
    if (isAdminOrStaff(req)) {
      return 100;
    }
    // Standard limits for regular users
    return 20;
  },
  message: 'Too many file uploads, please try again later',
  keyGenerator,
  handler,
  store: createRedisStore('rl:upload:')
});

/**
 * Payment Rate Limiter
 * For payment initiation endpoints
 * Strict limits to prevent payment spam
 * Limits: 10 payment attempts per hour per user
 */
export const paymentLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: 10, // Limit each user to 10 payment attempts per hour
  message: 'Too many payment attempts, please try again later',
  keyGenerator,
  handler,
  store: createRedisStore('rl:payment:')
});

/**
 * API Rate Limiter
 * For general API endpoints
 * Moderate limits for normal operations
 * Limits:
 * - Admin/Staff: 300 requests per minute
 * - Regular users: 60 requests per minute
 */
export const apiLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: async (req) => {
    // Higher limits for admin/staff users
    if (isAdminOrStaff(req)) {
      return parseInt(process.env.ADMIN_API_RATE_LIMIT) || 300;
    }
    // Standard limits for regular users
    return 60;
  },
  message: 'Too many requests, please try again later',
  keyGenerator,
  handler,
  store: createRedisStore('rl:api:')
});

/**
 * Tracking Rate Limiter
 * For GPS location updates from drivers
 * Higher limits as these are frequent
 * Limits: 1000 requests per minute per driver
 */
export const trackingLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: 1000, // Limit each driver to 1000 location updates per minute
  message: 'Too many tracking updates, please slow down',
  keyGenerator,
  handler,
  store: createRedisStore('rl:tracking:')
});

export default {
  globalLimiter,
  authLimiter,
  otpLimiter,
  otpVerifyLimiter,
  uploadLimiter,
  paymentLimiter,
  apiLimiter,
  trackingLimiter
};
