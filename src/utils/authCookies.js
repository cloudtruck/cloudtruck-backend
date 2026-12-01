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
const LEGACY_REFRESH_COOKIE = 'refreshToken';

/** staff, internal and super-admin all use the admin dashboard => 'staff'. */
export const cookieScopeForRole = (role) => (AUTH_SCOPES.includes(role) ? role : 'staff');

export const refreshCookieName = (scope) => `${LEGACY_REFRESH_COOKIE}_${scope}`;

const baseOptions = () => ({
  httpOnly: true,
  secure: process.env.NODE_ENV === 'production'
});

export const setAuthCookies = (res, { accessToken, refreshToken }, role) => {
  res.cookie('accessToken', accessToken, { ...baseOptions(), maxAge: THIRTY_DAYS_MS });
  res.cookie(refreshCookieName(cookieScopeForRole(role)), refreshToken, {
    ...baseOptions(),
    sameSite: 'lax',
    maxAge: THIRTY_DAYS_MS
  });
  // Drop the old shared cookie so it can never be picked up for the wrong app again.
  res.clearCookie(LEGACY_REFRESH_COOKIE);
};

export const clearAuthCookies = (res, role) => {
  res.clearCookie('accessToken');
  res.clearCookie(refreshCookieName(cookieScopeForRole(role)), { ...baseOptions(), sameSite: 'lax' });
  res.clearCookie(LEGACY_REFRESH_COOKIE);
};
