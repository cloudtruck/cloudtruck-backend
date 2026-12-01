/**
 * Normalize a phone number to digits-only with country code (e.g. "918459727003").
 * Strips spaces, dashes and a leading "+". A bare 10-digit number gets "91" prefixed.
 * Returns the input unchanged if falsy.
 */
export const normalizePhone = (phone) => {
  if (!phone) return phone;
  const digits = String(phone).replace(/[\s-]/g, '').replace(/^\+/, '');
  return /^\d{10}$/.test(digits) ? `91${digits}` : digits;
};

export default normalizePhone;
