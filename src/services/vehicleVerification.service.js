import axios from 'axios';
import { DHBOSS_CONFIG } from '../config/dhboss.config.js';
import logger from '../utils/logger.js';

/**
 * Vehicle verification via DH BOSS: RC lookup + FASTag lookup.
 *
 * Soft-fail contract (same as GSTVerificationService): never throws. Every
 * result is `{ ok, source, fetchedAt, data?, error?, skipped? }` so callers
 * can keep going when the vendor is down or unconfigured.
 */

const SOURCE = 'dhboss';

function failure(error, skipped = false) {
  const result = { ok: false, source: SOURCE, fetchedAt: new Date(), error };
  if (skipped) result.skipped = true;
  return result;
}

async function lookup(endpoint, payload, label) {
  if (!DHBOSS_CONFIG.enabled) {
    logger.warn(`${label} lookup disabled (DHBOSS_VERIFICATION_ENABLED != true). Skipping.`);
    return failure(`${label} lookup is disabled`, true);
  }

  if (!DHBOSS_CONFIG.apiKey) {
    logger.error('DH BOSS API key not configured');
    return failure(`${label} lookup is not configured`);
  }

  try {
    const response = await axios.post(
      `${DHBOSS_CONFIG.apiUrl}/apicall/${endpoint}/`,
      { ...payload, apikeyfill: DHBOSS_CONFIG.apiKey },
      {
        timeout: DHBOSS_CONFIG.timeout,
        headers: { 'Content-Type': 'application/json' }
      }
    );

    const data = response.data;
    if (!data || typeof data !== 'object') {
      return failure(`${label} lookup returned an unexpected response`);
    }

    logger.info(`${label} lookup succeeded`);
    return { ok: true, source: SOURCE, fetchedAt: new Date(), data };
  } catch (error) {
    logger.error(`Error during ${label} lookup:`, error.message);

    if (error.response) {
      const status = error.response.status;
      const message = error.response.data?.message || error.response.data?.error;

      if (status === 401 || status === 403) return failure('API authentication failed');
      if (status === 429) return failure('API rate limit exceeded');
      if (status === 404) return failure(`${label} not found for this vehicle`);
      return failure(message || `${label} lookup failed`);
    }

    if (error.request) {
      return failure(`Network error while contacting ${label} lookup service`);
    }

    return failure(error.message || 'Unknown error during lookup');
  }
}

class VehicleVerificationService {
  /**
   * Fetch RC details from the RTO vehicle info endpoint.
   * @param {string} vehicleNumber - Registration number
   * @returns {Promise<Object>} Soft-fail result
   */
  static fetchRc(vehicleNumber) {
    return lookup('rto_vehicle_info', { vehicleId: vehicleNumber }, 'RC');
  }

  /**
   * Fetch FASTag details (issuer, tag id, status) for a registration number.
   * @param {string} vehicleNumber - Registration number
   * @param {string} [billerId] - Biller code of the bank that issued the tag
   * @returns {Promise<Object>} Soft-fail result
   */
  static fetchFastag(vehicleNumber, billerId = DHBOSS_CONFIG.billerId) {
    // fastag_details rejects a request without a biller code, so fail locally
    // instead of spending a paid hit on a guaranteed 400.
    if (DHBOSS_CONFIG.enabled && !billerId) {
      logger.error('DHBOSS_BILLER_ID not configured');
      return Promise.resolve(failure('FASTag lookup is not configured'));
    }

    return lookup(
      'fastag_details',
      { registration_no: vehicleNumber, billerid: billerId },
      'FASTag'
    );
  }

  /**
   * Fetch both RC and FASTag data for a registration number.
   * @param {string} vehicleNumber - Registration number
   * @param {string} [billerId] - FASTag issuer biller code; config default when omitted
   * @returns {Promise<{rc: Object, fastag: Object}>}
   */
  static async fetchVehicleData(vehicleNumber, billerId) {
    const [rc, fastag] = await Promise.all([
      this.fetchRc(vehicleNumber),
      this.fetchFastag(vehicleNumber, billerId)
    ]);

    return { rc, fastag };
  }
}

export default VehicleVerificationService;
