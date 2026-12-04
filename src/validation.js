'use strict';

const { badRequest } = require('./errors');

const DECISIONS = Object.freeze(['APPROVED', 'REJECTED']);
const OBJECT_ID_PATTERN = /^[a-f\d]{24}$/i;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validateClaimId(id, field = 'id') {
  if (typeof id !== 'string' || !OBJECT_ID_PATTERN.test(id)) {
    throw badRequest(`${field} must be a 24-character hex ObjectId`);
  }
  return id;
}

function validateDecisionBody(body) {
  if (!isPlainObject(body)) {
    throw badRequest('Request body must be a JSON object');
  }
  const { decision, adjusterId } = body;
  if (!DECISIONS.includes(decision)) {
    throw badRequest(`decision must be one of ${DECISIONS.join(', ')}`);
  }
  if (typeof adjusterId !== 'string' || adjusterId.trim() === '') {
    throw badRequest('adjusterId must be a non-empty string');
  }
  return { decision, adjusterId: adjusterId.trim() };
}

function validateFraudScoreBody(body) {
  if (!isPlainObject(body)) {
    throw badRequest('Request body must be a JSON object');
  }
  const claimId = validateClaimId(body.claimId, 'claimId');
  const { score } = body;
  if (typeof score !== 'number' || !Number.isFinite(score) || score < 0 || score > 1) {
    throw badRequest('score must be a number between 0 and 1');
  }
  return { claimId, score };
}

module.exports = { DECISIONS, validateClaimId, validateDecisionBody, validateFraudScoreBody };
