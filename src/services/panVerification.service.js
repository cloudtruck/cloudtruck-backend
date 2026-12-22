import axios from 'axios';
import crypto from 'crypto';
import { GROWAPI_CONFIG } from '../config/growapi.config.js';
import ApiError from '../utils/ApiError.js';
import logger from '../utils/logger.js';

const PAN_PATH = '/v1/pan';

/**
 * PAN Verification Service
 * Calls GrowAPI (paid per successful check). Only this service talks to GrowAPI.
 */
class PanVerificationService {
  /**
   * Same customer, PAN and day give the same reference_id, so a same-day retry
   * is not billed twice. The raw PAN is hashed so it is not sent in the id.
   */
  static buildReferenceId(customerId, pan, now = new Date()) {
    const day = now.toISOString().slice(0, 10).replace(/-/g, '');
    const digest = crypto.createHash('sha256').update(pan).digest('hex').slice(0, 16);
    return `pan-${customerId}-${digest}-${day}`;
  }

  /**
   * @returns {Promise<{ referenceId: string, holderName: string }>}
   * @throws {ApiError} 422 not verified, 429 rate limited, 503 unavailable
   */
  static async verifyPan(pan, { customerId, now = new Date() } = {}) {
    const apiKey = GROWAPI_CONFIG.apiKey;
    if (!apiKey) {
      logger.error('GrowAPI key not configured');
      throw new ApiError(503, 'PAN verification is temporarily unavailable');
    }
    // Test keys return sample data for any PAN, so they must never reach production.
    if (process.env.NODE_ENV === 'production' && apiKey.startsWith('gro_test_')) {
      logger.error('GrowAPI test key configured in production');
      throw new ApiError(503, 'PAN verification is temporarily unavailable');
    }

    const referenceId = this.buildReferenceId(customerId, pan, now);

    let response;
    try {
      response = await axios.post(
        `${GROWAPI_CONFIG.apiUrl}${PAN_PATH}`,
        { reference_id: referenceId, pan_number: pan },
        {
          headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
          timeout: GROWAPI_CONFIG.timeout
        }
      );
    } catch (error) {
      // Log only status and code: the axios error holds the request (PAN and key).
      logger.error(`GrowAPI PAN request failed: status=${error.response?.status} code=${error.response?.data?.error?.code || error.code} request_id=${error.response?.data?.request_id}`);
      throw this.mapUpstreamError(error);
    }

    // HTTP 200 alone is not enough: require the explicit success markers and the same PAN.
    const body = response?.data;
    const result = body?.data?.result;
    const confirmed = body?.status === 'success'
      && body?.data?.meta?.status === 'success'
      && result?.panNumber === pan
      && typeof result?.name === 'string'
      && result.name.trim() !== '';

    if (!confirmed) {
      logger.warn(`GrowAPI did not confirm PAN: request_id=${body?.request_id}`);
      throw new ApiError(422, 'PAN could not be verified. Check the number and try again.');
    }

    return { referenceId, holderName: result.name.trim() };
  }

  static mapUpstreamError(error) {
    const status = error.response?.status;
    if (status === 400 || status === 404) {
      return new ApiError(422, 'PAN could not be verified. Check the number and try again.');
    }
    if (status === 429) {
      return new ApiError(429, 'Too many PAN checks right now, please try again later');
    }
    // 401, 402, 502, timeouts and network errors: the customer cannot fix these.
    return new ApiError(503, 'PAN verification is temporarily unavailable');
  }
}

export default PanVerificationService;
