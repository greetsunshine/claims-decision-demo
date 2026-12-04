'use strict';

const mongoose = require('mongoose');

const DECISIONS = Object.freeze(['APPROVED', 'REJECTED']);
const FRAUD_THRESHOLD = 0.8;
// Printable ASCII, no spaces; generous length for UUIDs / ULIDs / composite keys.
const IDEMPOTENCY_KEY_RE = /^[\x21-\x7E]{1,255}$/;

function isValidObjectId(value) {
  return (
    typeof value === 'string' &&
    /^[0-9a-fA-F]{24}$/.test(value) &&
    mongoose.Types.ObjectId.isValid(value)
  );
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Parses a raw request body (Buffer) as JSON. Returns { ok, value } or { ok:false, message }. */
function parseJsonBody(raw) {
  if (!Buffer.isBuffer(raw) || raw.length === 0) {
    return { ok: false, message: 'Request body must be a JSON object' };
  }
  try {
    return { ok: true, value: JSON.parse(raw.toString('utf8')) };
  } catch {
    return { ok: false, message: 'Request body is not valid JSON' };
  }
}

/** Body of POST /claims/:id/decision: exactly { decision }. Identity never comes from here. */
function validateDecisionBody(body) {
  if (!isPlainObject(body)) return { ok: false, message: 'Request body must be a JSON object' };
  const extra = Object.keys(body).filter((k) => k !== 'decision');
  if (extra.length) {
    return { ok: false, message: `Unexpected field(s): ${extra.join(', ')}. Only "decision" is accepted` };
  }
  if (!DECISIONS.includes(body.decision)) {
    return { ok: false, message: `decision must be one of ${DECISIONS.join(', ')}` };
  }
  return { ok: true, value: { decision: body.decision } };
}

/** Body of POST /webhooks/fraud-score: { claimId, score } with score in [0, 1]. */
function validateFraudScoreBody(body) {
  if (!isPlainObject(body)) return { ok: false, message: 'Request body must be a JSON object' };
  const extra = Object.keys(body).filter((k) => k !== 'claimId' && k !== 'score');
  if (extra.length) return { ok: false, message: `Unexpected field(s): ${extra.join(', ')}` };
  if (!isValidObjectId(body.claimId)) return { ok: false, message: 'claimId must be a valid claim id' };
  const { score } = body;
  if (typeof score !== 'number' || !Number.isFinite(score) || score < 0 || score > 1) {
    return { ok: false, message: 'score must be a number between 0 and 1' };
  }
  return { ok: true, value: { claimId: body.claimId, score } };
}

function validateIdempotencyKey(value) {
  if (value === undefined || value === '') {
    return { ok: false, message: 'Idempotency-Key header is required' };
  }
  if (typeof value !== 'string' || !IDEMPOTENCY_KEY_RE.test(value)) {
    return { ok: false, message: 'Idempotency-Key must be 1-255 printable characters with no spaces' };
  }
  return { ok: true, value };
}

module.exports = {
  DECISIONS,
  FRAUD_THRESHOLD,
  isValidObjectId,
  parseJsonBody,
  validateDecisionBody,
  validateFraudScoreBody,
  validateIdempotencyKey,
};
