import rateLimit from 'express-rate-limit';
import { RedisStore } from 'rate-limit-redis';
import redisClient from '../config/redis.js';
import ApiError from '../utils/ApiError.js';
import jwt from 'jsonwebtoken';
import { normalizePhone } from '../utils/phone.js';

const envInt = (name, fallback) => {
  const n = Number.parseInt(process.env[name], 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

// Suite-wide limiters are inert under test: every spec would otherwise share one
// memory-store window and start failing unrelated assertions with 429. The
// per-feature limiters (OTP, tracking, upload, payment) stay active because their
// own specs assert enforcement.
const skipInTest = () => process.env.NODE_ENV === 'test';

const getBearerToken = (req) => {
  const header = req.headers?.authorization;
  if (typeof header !== 'string' || !header.startsWith('Bearer ')) return null;
  const token = header.slice(7).trim();
  return token || null;
};

const getVerifiedAuth = (req) => {
  if (req.user?._id) {
    return { id: String(req.user._id), role: req.user.role };
  }

  const token = getBearerToken(req);
  if (!token || !process.env.ACCESS_TOKEN_SECRET) return null;

  try {
    const decoded = jwt.verify(token, process.env.ACCESS_TOKEN_SECRET);
    if (!decoded?._id) return null;
    return { id: String(decoded._id), role: decoded.role };
  } catch {
    return null;
  }
};

/**
 * Custom key generator for rate limiter
 * Uses verified user identity when available, otherwise IP address.
 */
const keyGenerator = (req) => {
  const auth = getVerifiedAuth(req);
  if (auth?.id) {
    return `user:${auth.id}`;
  }
  return req.ip || req.connection?.remoteAddress;
};

/**
 * Check if user is admin or staff
 */
const isAdminOrStaff = (req) => {
  const auth = getVerifiedAuth(req);
  const role = String(auth?.role || '').toLowerCase();
  return ['admin', 'super-admin', 'staff', 'operations', 'internal'].includes(role);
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
  windowMs: envInt('RATE_LIMIT_WINDOW_MS', 15 * 60 * 1000), // 15 minutes
  max: async (req) => {
    // Higher limits for admin/staff users
    if (isAdminOrStaff(req)) {
      return envInt('ADMIN_RATE_LIMIT', 1000);
    }
    // Standard limits for regular users
    return envInt('GLOBAL_RATE_LIMIT', 200);
  },
  message: 'Too many requests from this IP, please try again later',
  standardHeaders: true, // Return rate limit info in `RateLimit-*` headers
  legacyHeaders: false, // Disable `X-RateLimit-*` headers
  keyGenerator,
  handler,
  skip: (req) => {
    if (skipInTest()) return true;
    // Skip rate limiting for health check endpoint
    return req.path === '/health' || req.path === '/api/v1/health';
  },
  store: createRedisStore('rl:global:')
});

/**
 * Auth Rate Limiter
 * For login, register, OTP endpoints
 * Stricter limits to prevent brute force attacks
 * Limits: 5 requests per 5 minutes per IP
 */
export const authLimiter = rateLimit({
  windowMs: 5 * 60 * 1000, // 5 minutes
  max: 5, // Limit each IP to 5 login requests per windowMs
  message: 'Too many authentication attempts, please try again later',
  skipSuccessfulRequests: false, // Count all requests, even successful ones
  keyGenerator: (req) => req.ip || req.connection?.remoteAddress,
  skip: skipInTest,
  handler,
  store: createRedisStore('rl:auth:')
});

/**
 * Refresh-token limiter.
 * Every admin page load refreshes the session (the access token is in memory only),
 * so successful refreshes must not count; only failed attempts (invalid/reused tokens) do.
 */
export const refreshLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  max: 5,
  message: 'Too many authentication attempts, please try again later',
  skipSuccessfulRequests: true,
  keyGenerator: (req) => req.ip || req.connection?.remoteAddress,
  skip: skipInTest,
  handler,
  store: createRedisStore('rl:refresh:')
});

/**
 * OTP Rate Limiter
 * For OTP generation endpoints
 * Very strict to prevent SMS bombing
 * Limits: 3 requests per hour per phone number
 */
const otpPhoneKey = (prefix) => (req) => {
  const phone = normalizePhone(req.body?.phone || req.query?.phone);
  return phone ? `${prefix}${phone}` : (req.ip || req.connection?.remoteAddress);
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
 * PIN Login Rate Limiter
 * Only failed attempts count (successful logins are not limited here; the
 * per-account lockout handles those). Limits: 10 failed PIN logins per 15
 * minutes per phone number.
 */
export const pinLoginLimiter = rateLimit({
  windowMs: envInt('PIN_LOGIN_WINDOW_MS', 15 * 60 * 1000),
  limit: () => envInt('PIN_LOGIN_LIMIT', 10),
  message: 'Too many PIN login attempts for this phone number, please try again later',
  skipSuccessfulRequests: true,
  keyGenerator: otpPhoneKey('pin:login:'),
  handler: otpRateLimitHandler('Too many PIN attempts. Please try again in a few minutes.'),
  store: createRedisStore('rl:pin-login:')
});

/**
 * PIN Status Rate Limiter
 * Keyed by client IP, not phone: the threat is walking through many numbers.
 * Limits: 30 checks per 15 minutes per IP (env: PIN_STATUS_LIMIT, PIN_STATUS_WINDOW_MS).
 */
export const pinStatusLimiter = rateLimit({
  windowMs: envInt('PIN_STATUS_WINDOW_MS', 15 * 60 * 1000),
  limit: () => envInt('PIN_STATUS_LIMIT', 30),
  message: 'Too many PIN status checks, please try again later',
  keyGenerator: (req) => req.ip || req.connection?.remoteAddress,
  handler,
  store: createRedisStore('rl:pin-status:')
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
 * Quote Accept Rate Limiter
 * Customer accept calls on PATCH /bookings/:id/quote/accept
 * Limits: 20 accept/decline attempts per 15 minutes per user
 */
export const quoteAcceptLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  message: 'Too many quote responses, please try again later',
  keyGenerator,
  handler,
  store: createRedisStore('rl:quote-accept:')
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
      return envInt('ADMIN_API_RATE_LIMIT', 300);
    }
    // Standard limits for regular users
    return 60;
  },
  message: 'Too many requests, please try again later',
  keyGenerator,
  skip: skipInTest,
  handler,
  store: createRedisStore('rl:api:')
});

/**
 * Rate estimate Rate Limiter
 * Public endpoint that can spend a Google Directions call, so tighter than the
 * global anonymous budget (100 vs 200 per 15 minutes) to bound that spend.
 */
export const estimateLimiter = rateLimit({
  windowMs: envInt('RATE_LIMIT_WINDOW_MS', 15 * 60 * 1000),
  max: envInt('ESTIMATE_RATE_LIMIT', 100),
  message: 'Too many estimates requested, please try again later',
  keyGenerator,
  skip: skipInTest,
  handler,
  store: createRedisStore('rl:estimate:')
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
