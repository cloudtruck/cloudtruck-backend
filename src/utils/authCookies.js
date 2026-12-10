/**
 * Auth cookie helpers.
 *
 * The customer site (www), the admin dashboard (crm) and the API share one registrable domain, so
 * every web app talks to the API with the same cookie jar. A single `refreshToken` cookie meant a
 * customer login overwrote the admin's refresh cookie (and the other way round). The refresh cookie
 * is therefore scoped by app: `refreshToken_<scope>`. The `accessToken` cookie is unchanged
 * (verifyJWT prefers the Authorization header; the cookie is only a fallback).
 */

export const AUTH_SCOPES = ['customer', 'driver', 'supplier', 'staff'];

const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;
const FIFTEEN_MINUTES_MS = 15 * 60 * 1000;
const LEGACY_REFRESH_COOKIE = 'refreshToken';

const parseDurationMs = (value, fallbackMs) => {
  if (typeof value !== 'string' || value.trim() === '') return fallbackMs;
  const match = value.trim().match(/^(\d+)([smhd])$/i);
  if (!match) return fallbackMs;
  const amount = Number.parseInt(match[1], 10);
  if (!Number.isFinite(amount) || amount <= 0) return fallbackMs;
  const unit = match[2].toLowerCase();
  const multipliers = { s: 1000, m: 60 * 1000, h: 60 * 60 * 1000, d: 24 * 60 * 60 * 1000 };
  return amount * multipliers[unit];
};

export const getAccessTokenCookieMaxAgeMs = () =>
  parseDurationMs(process.env.ACCESS_TOKEN_EXPIRY, FIFTEEN_MINUTES_MS);

/** staff, internal and super-admin all use the admin dashboard => 'staff'. */
export const cookieScopeForRole = (role) => (AUTH_SCOPES.includes(role) ? role : 'staff');

export const refreshCookieName = (scope) => `${LEGACY_REFRESH_COOKIE}_${scope}`;

const baseOptions = () => {
  const options = {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production'
  };

  const domain = process.env.COOKIE_DOMAIN?.trim();
  if (domain) {
    options.domain = domain;
  }

  return options;
};

export const setAuthCookies = (res, { accessToken, refreshToken }, role) => {
  res.cookie('accessToken', accessToken, {
    ...baseOptions(),
    sameSite: 'lax',
    maxAge: getAccessTokenCookieMaxAgeMs()
  });
  res.cookie(refreshCookieName(cookieScopeForRole(role)), refreshToken, {
    ...baseOptions(),
    sameSite: 'lax',
    maxAge: THIRTY_DAYS_MS
  });
  // Drop the old shared cookie so it can never be picked up for the wrong app again.
  res.clearCookie(LEGACY_REFRESH_COOKIE, baseOptions());
};

export const clearAuthCookies = (res, role) => {
  const options = { ...baseOptions(), sameSite: 'lax' };
  res.clearCookie('accessToken', options);
  res.clearCookie(refreshCookieName(cookieScopeForRole(role)), options);
  res.clearCookie(LEGACY_REFRESH_COOKIE, options);
};
