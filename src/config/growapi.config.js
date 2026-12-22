/**
 * GrowAPI configuration (PAN verification).
 * Getters read process.env on each access so env changes apply without a reload.
 */
export const GROWAPI_CONFIG = {
  get apiKey() {
    return process.env.GROWAPI_API_KEY;
  },
  get apiUrl() {
    return process.env.GROWAPI_API_URL || 'https://api.growapi.in';
  },
  timeout: 30000 // 30 seconds
};

export default GROWAPI_CONFIG;
