/**
 * DH BOSS Configuration
 * Vehicle RC + FASTag verification API settings
 */
export const DHBOSS_CONFIG = {
  enabled: process.env.DHBOSS_VERIFICATION_ENABLED === 'true',
  apiKey: process.env.DHBOSS_API_KEY,
  // Biller code required by the fastag_details endpoint (e.g. HDFC00000NAT5K)
  billerId: process.env.DHBOSS_BILLER_ID,
  apiUrl: process.env.DHBOSS_API_URL || 'https://api.dhboss.com',
  timeout: 15000, // 15 seconds
  // Each lookup is billed per hit, so a fetched result is reused for this long.
  cacheTtlMs: 24 * 60 * 60 * 1000
};

export default DHBOSS_CONFIG;
