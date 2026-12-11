/**
 * Escape every regex metacharacter in untrusted input before building a RegExp.
 *
 * User-supplied search/city/name strings used to be interpolated straight into
 * `new RegExp(input, 'i')`. A malformed pattern threw a SyntaxError (HTTP 500) and
 * a crafted pattern such as `(a+)+$` could hang the event loop (ReDoS).
 * Always route untrusted text through this helper.
 *
 * @param {unknown} value
 * @returns {string}
 */
export const escapeRegex = (value) =>
  String(value ?? '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Case-insensitive "contains" matcher built from untrusted input.
 *
 * @param {unknown} value
 * @returns {RegExp}
 */
export const regexContains = (value) => new RegExp(escapeRegex(value), 'i');

export default escapeRegex;
