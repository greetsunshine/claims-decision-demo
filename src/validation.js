'use strict';

const mongoose = require('mongoose');
const { badRequest } = require('./errors');

const DECISIONS = Object.freeze(['APPROVED', 'REJECTED']);
const MAX_ADJUSTER_ID_LENGTH = 128;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// Strict: only 24-hex-char ids. mongoose.isValidObjectId also accepts any
// 12-char string, which would let junk ids through as "valid".
function isValidId(value) {
  return typeof value === 'string' && /^[0-9a-fA-F]{24}$/.test(value) && mongoose.isValidObjectId(value);
}

function validateClaimId(id, field = 'id') {
  if (!isValidId(id)) {
    throw badRequest(`${field} must be a valid claim id`, { field });
  }
  return id;
}

function validateDecisionBody(body) {
  if (!isPlainObject(body)) {
    throw badRequest('Request body must be a JSON object');
  }
  const { decision, adjusterId } = body;
  const errors = [];

  if (!DECISIONS.includes(decision)) {
    errors.push({ field: 'decision', message: `decision must be one of ${DECISIONS.join(', ')}` });
  }
  if (typeof adjusterId !== 'string' || adjusterId.trim() === '') {
    errors.push({ field: 'adjusterId', message: 'adjusterId must be a non-empty string' });
  } else if (adjusterId.length > MAX_ADJUSTER_ID_LENGTH) {
    errors.push({ field: 'adjusterId', message: `adjusterId must be at most ${MAX_ADJUSTER_ID_LENGTH} characters` });
  }

  if (errors.length) throw badRequest('Invalid decision request', errors);
  return { decision, adjusterId: adjusterId.trim() };
}

function validateFraudScoreBody(body) {
  if (!isPlainObject(body)) {
    throw badRequest('Request body must be a JSON object');
  }
  const { claimId, score } = body;
  const errors = [];

  if (!isValidId(claimId)) {
    errors.push({ field: 'claimId', message: 'claimId must be a valid claim id' });
  }
  // Must be a real JSON number: "0.9" (string), NaN, Infinity are rejected.
  if (typeof score !== 'number' || !Number.isFinite(score) || score < 0 || score > 1) {
    errors.push({ field: 'score', message: 'score must be a number between 0 and 1' });
  }

  if (errors.length) throw badRequest('Invalid fraud score payload', errors);
  return { claimId, score };
}

module.exports = { validateClaimId, validateDecisionBody, validateFraudScoreBody, DECISIONS };
