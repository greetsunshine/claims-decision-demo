'use strict';

const jwt = require('jsonwebtoken');

const ADJUSTER_ROLE = 'adjuster';

/**
 * Verifies an `Authorization: Bearer <jwt>` header. The token must be HS256,
 * signed with AUTH_JWT_SECRET, unexpired, carry an `exp`, and name the user in
 * `sub`. Roles come from the `roles` array claim.
 *
 * Returns { ok: true, user } or { ok: false, code, message }.
 */
function authenticateBearer(authorizationHeader, secret) {
  if (typeof authorizationHeader !== 'string' || authorizationHeader.length === 0) {
    return { ok: false, code: 'MISSING_TOKEN', message: 'Authorization bearer token is required' };
  }
  const match = /^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/.exec(authorizationHeader.trim());
  if (!match) {
    return { ok: false, code: 'MALFORMED_TOKEN', message: 'Authorization header must be "Bearer <token>"' };
  }

  let payload;
  try {
    payload = jwt.verify(match[1], secret, { algorithms: ['HS256'] });
  } catch (err) {
    const code = err.name === 'TokenExpiredError' ? 'TOKEN_EXPIRED' : 'INVALID_TOKEN';
    return { ok: false, code, message: code === 'TOKEN_EXPIRED' ? 'Token has expired' : 'Token is invalid' };
  }

  if (typeof payload !== 'object' || payload === null) {
    return { ok: false, code: 'INVALID_TOKEN', message: 'Token is invalid' };
  }
  if (typeof payload.exp !== 'number') {
    return { ok: false, code: 'INVALID_TOKEN', message: 'Token must carry an expiry (exp)' };
  }
  if (typeof payload.sub !== 'string' || payload.sub.trim() === '' || payload.sub.length > 200) {
    return { ok: false, code: 'INVALID_TOKEN', message: 'Token must identify the user (sub)' };
  }
  const roles = Array.isArray(payload.roles) ? payload.roles.filter((r) => typeof r === 'string') : [];

  return {
    ok: true,
    user: {
      userId: payload.sub,
      name: typeof payload.name === 'string' ? payload.name.slice(0, 200) : undefined,
      roles,
    },
  };
}

function isAdjuster(user) {
  return Boolean(user) && user.roles.includes(ADJUSTER_ROLE);
}

module.exports = { authenticateBearer, isAdjuster, ADJUSTER_ROLE };
