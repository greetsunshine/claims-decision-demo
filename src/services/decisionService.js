'use strict';

const crypto = require('node:crypto');
const { Claim, Payout, IdempotencyRecord } = require('../models');
const { CURRENCY, isValidAmountPaise } = require('../models/money');
const { recordAudit, actorFromUser } = require('../audit');
const { runInTransaction, isDuplicateKeyError } = require('../transaction');
const { serializeClaim, serializePayout } = require('../serializers');
const { errorBody } = require('../errors');

const MAX_ATTEMPTS = 3;

function hashRequest(claimId, decision) {
  return crypto.createHash('sha256').update(JSON.stringify({ claimId, decision })).digest('hex');
}

/** Plain JSON copy, so a stored response replays byte-for-byte the same. */
function toJson(value) {
  return JSON.parse(JSON.stringify(value));
}

/**
 * Decides a claim on behalf of an authenticated adjuster.
 *
 * Everything happens in one transaction: idempotency lookup, the conditional
 * PENDING -> decision update, the payout insert, the stored idempotency
 * response and the audit entry. Either all of it commits or none of it does.
 *
 * Returns { statusCode, body, replayed }.
 */
async function decideClaim({ claimId, decision, user, idempotencyKey }) {
  const requestHash = hashRequest(claimId, decision);
  const actor = actorFromUser(user);
  const auditBase = { kind: 'DECISION_ATTEMPT', claimId, actor };
  const auditDetails = { requestedDecision: decision, idempotencyKey };

  for (let attempt = 1; ; attempt += 1) {
    try {
      return await runInTransaction(async (session) => {
        const existing = await IdempotencyRecord.findOne({ userId: user.userId, key: idempotencyKey })
          .session(session)
          .lean();

        if (existing) {
          if (existing.requestHash !== requestHash) {
            await recordAudit(
              { ...auditBase, outcome: 'REFUSED', reason: 'IDEMPOTENCY_KEY_REUSED', httpStatus: 422, details: auditDetails },
              session,
            );
            return {
              statusCode: 422,
              body: errorBody(
                'IDEMPOTENCY_KEY_REUSED',
                'This Idempotency-Key was already used for a different request',
              ),
              replayed: false,
            };
          }
          await recordAudit(
            {
              ...auditBase,
              outcome: 'REPLAYED',
              reason: 'IDEMPOTENT_REPLAY',
              httpStatus: existing.response.statusCode,
              details: auditDetails,
            },
            session,
          );
          return { statusCode: existing.response.statusCode, body: existing.response.body, replayed: true };
        }

        const now = new Date();
        const outcome = await applyDecision({ claimId, decision, user, now, session });

        const body = toJson(outcome.body);
        await IdempotencyRecord.create(
          [{
            userId: user.userId,
            key: idempotencyKey,
            requestHash,
            claimId,
            response: { statusCode: outcome.statusCode, body },
            createdAt: now,
          }],
          { session },
        );
        await recordAudit(
          {
            ...auditBase,
            outcome: outcome.applied ? 'APPLIED' : 'REFUSED',
            reason: outcome.reason,
            httpStatus: outcome.statusCode,
            details: { ...auditDetails, ...outcome.auditDetails },
          },
          session,
        );
        return { statusCode: outcome.statusCode, body, replayed: false };
      });
    } catch (err) {
      // Two requests with the same key raced; the loser retries and replays the winner's response.
      if (attempt < MAX_ATTEMPTS && isDuplicateKeyError(err, 'cds_idem_user_key_unique')) continue;
      throw err;
    }
  }
}

async function applyDecision({ claimId, decision, user, now, session }) {
  const claim = await Claim.findById(claimId).session(session).lean();
  if (!claim) {
    return refused(404, 'CLAIM_NOT_FOUND', 'Claim not found');
  }
  if (claim.status !== 'PENDING') {
    return refused(409, 'CLAIM_NOT_PENDING', `Claim is ${claim.status}; only PENDING claims can be decided`, {
      claimStatus: claim.status,
    });
  }
  if (decision === 'APPROVED' && (claim.currency !== CURRENCY || !isValidAmountPaise(claim.amountPaise))) {
    return refused(
      422,
      'UNSUPPORTED_CLAIM_AMOUNT',
      'Claim amount must be a positive whole number of paise in INR before it can be approved',
      { currency: claim.currency, amountPaise: claim.amountPaise },
    );
  }

  const decisionRecord = {
    outcome: decision,
    decidedBy: { type: 'USER', userId: user.userId, name: user.name },
    decidedAt: now,
  };
  // The status filter makes this a compare-and-set: it applies only while the claim is still PENDING.
  const update = await Claim.updateOne(
    { _id: claim._id, status: 'PENDING' },
    { $set: { status: decision, decision: decisionRecord } },
    { session, runValidators: true },
  );
  if (update.modifiedCount !== 1) {
    return refused(409, 'CLAIM_NOT_PENDING', 'Claim was decided concurrently; only PENDING claims can be decided');
  }

  let payout = null;
  if (decision === 'APPROVED') {
    [payout] = await Payout.create(
      [{
        claimId: claim._id,
        amountPaise: claim.amountPaise,
        currency: CURRENCY,
        status: 'SCHEDULED',
        approvedBy: { userId: user.userId, name: user.name },
      }],
      { session },
    );
  }

  const updated = await Claim.findById(claim._id).session(session).lean();
  return {
    applied: true,
    statusCode: 200,
    reason: decision,
    body: { claim: serializeClaim(updated), payout: serializePayout(payout) },
    auditDetails: { resultingStatus: decision, payoutId: payout ? String(payout._id) : undefined },
  };
}

function refused(statusCode, code, message, auditDetails = {}) {
  return { applied: false, statusCode, reason: code, body: errorBody(code, message), auditDetails };
}

module.exports = { decideClaim, hashRequest };
