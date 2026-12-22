export const PAN_REGEX = /^[A-Z]{5}[0-9]{4}[A-Z]$/;

/** A GSTIN carries its PAN in characters 3-12. Returns null when the GSTIN is not 15 characters. */
export const panFromGst = (gst) => {
  const clean = String(gst || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  return clean.length === 15 ? clean.substring(2, 12) : null;
};

/** Masks each word of a holder name, e.g. 'SAMPLE USER' -> 'S***** U***'. */
export const maskHolderName = (name) => {
  const trimmed = typeof name === 'string' ? name.trim() : '';
  if (!trimmed) return null;
  return trimmed.split(/\s+/).map((word) => word[0] + '*'.repeat(word.length - 1)).join(' ');
};
