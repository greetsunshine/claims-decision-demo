'use strict';

const { AuditLog } = require('./models');

const MAX_TEXT = 128;

function clip(value) {
  if (value === undefined || value === null) return undefined;
  const text = String(value);
  return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}…` : text;
}

function actorFromUser(user) {
  return user ? { type: 'USER', userId: user.userId, roles: user.roles } : { type: 'ANONYMOUS' };
}

/**
 * Appends one audit entry. Pass a session to make the entry part of a
 * transaction, so the entry commits exactly when the change it describes does.
 */
async function recordAudit({ kind, outcome, reason, httpStatus, claimId, actor, details }, session) {
  const entry = {
    kind,
    outcome,
    reason,
    httpStatus,
    claimId: clip(claimId),
    actor,
    details: details || {},
    at: new Date(),
  };
  await AuditLog.create([entry], session ? { session } : undefined);
}

module.exports = { recordAudit, actorFromUser, clip };
