import crypto from 'crypto';
import ApiError from '../utils/ApiError.js';
import logger from '../utils/logger.js';

const SIGNATURE_HEADERS = ['x-ft-signature', 'x-webhook-signature', 'x-signature'];
const SECRET_HEADERS = ['x-ft-webhook-secret', 'x-webhook-secret'];

const safeEqual = (a, b) => {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  if (left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
};

const readHeader = (req, names) => {
  for (const name of names) {
    const value = req.header(name);
    if (typeof value === 'string' && value.length > 0) return value;
  }
  return null;
};

const normalizeSignature = (value) => value.replace(/^sha256=/i, '').trim();

const parseRawJsonBody = (req) => {
  if (Buffer.isBuffer(req.body)) {
    if (req.body.length === 0) return {};
    try {
      return JSON.parse(req.body.toString('utf8'));
    } catch {
      throw new ApiError(400, 'Invalid webhook JSON payload');
    }
  }

  if (req.body && typeof req.body === 'object') {
    return req.body;
  }

  return {};
};

/**
 * Verifies FreightTiger webhooks.
 * Expects the route to use express.raw({ type: 'application/json' }) so the raw
 * body is available for HMAC verification. Parses JSON into req.body after auth.
 */
export const verifyFreightTigerWebhook = (req, res, next) => {
  try {
    const secret = process.env.FT_WEBHOOK_SECRET;
    if (!secret) {
      const message = 'FT_WEBHOOK_SECRET is not configured; rejecting unsigned webhook';
      if (process.env.NODE_ENV === 'production') {
        logger.error(message);
      } else {
        logger.warn(message);
      }
      throw new ApiError(401, 'Unauthorized webhook');
    }

    const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.from(JSON.stringify(req.body ?? {}));
    const signature = readHeader(req, SIGNATURE_HEADERS);
    const sharedSecret = readHeader(req, SECRET_HEADERS);

    let authenticated = false;

    if (signature) {
      const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
      authenticated = safeEqual(normalizeSignature(signature), expected);
    } else if (sharedSecret) {
      authenticated = safeEqual(sharedSecret, secret);
    }

    if (!authenticated) {
      throw new ApiError(401, 'Unauthorized webhook');
    }

    req.rawBody = rawBody;
    req.body = parseRawJsonBody(req);
    next();
  } catch (error) {
    next(error);
  }
};

export default verifyFreightTigerWebhook;
