const mongoose = require('mongoose');
const { badRequest } = require('./errors');

const DECISIONS = ['APPROVED', 'REJECTED'];
const MAX_ID_LENGTH = 128;

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function parseClaimId(raw) {
  // Strict 24-hex check: ObjectId.isValid also accepts any 12-character string.
  if (typeof raw !== 'string' || !/^[a-f0-9]{24}$/i.test(raw)) {
    throw badRequest('Invalid claim id');
  }
  return new mongoose.Types.ObjectId(raw);
}

function parseDecisionBody(body) {
  if (!isPlainObject(body)) throw badRequest('Body must be a JSON object');
  const { decision, adjusterId } = body;
  if (!DECISIONS.includes(decision)) {
    throw badRequest(`decision must be one of ${DECISIONS.join(', ')}`);
  }
  if (typeof adjusterId !== 'string' || adjusterId.trim() === '' || adjusterId.length > MAX_ID_LENGTH) {
    throw badRequest('adjusterId must be a non-empty string');
  }
  return { decision, adjusterId: adjusterId.trim() };
}

function parseFraudScoreBody(body) {
  if (!isPlainObject(body)) throw badRequest('Body must be a JSON object');
  const claimId = parseClaimId(body.claimId);
  const { score } = body;
  if (typeof score !== 'number' || !Number.isFinite(score) || score < 0 || score > 1) {
    throw badRequest('score must be a number between 0 and 1');
  }
  return { claimId, score };
}

module.exports = { parseClaimId, parseDecisionBody, parseFraudScoreBody, DECISIONS };
