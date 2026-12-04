'use strict';

const { Claim, Payout, Alert, WebhookDelivery } = require('../models');
const { recordAudit } = require('../audit');
const { runInTransaction, isDuplicateKeyError } = require('../transaction');
const { parseJsonBody, validateFraudScoreBody, FRAUD_THRESHOLD } = require('../validation');
const { serializePayout } = require('../serializers');
const { errorBody } = require('../errors');

const SOURCE = 'fraud-score';
const WEBHOOK_ACTOR = Object.freeze({ type: 'WEBHOOK', userId: SOURCE });
const MAX_ATTEMPTS = 3;

class ClaimChangedConcurrently extends Error {}

function parsePayload(rawBody) {
  const parsed = parseJsonBody(rawBody);
  if (!parsed.ok) return parsed;
  return validateFraudScoreBody(parsed.value);
}

/**
 * Processes one authenticated fraud-score delivery.
 *
 * The delivery id is recorded in the same transaction as the processing.
 * A delivery that fails part-way (5xx) leaves no trace and can be retried.
 * A delivery that got a final answer can never be processed twice.
 *
 * Returns { statusCode, body }.
 */
async function processFraudSignal({ deliveryId, signedAt, rawBody }) {
  const payload = parsePayload(rawBody);
  const claimIdForAudit = payload.ok ? payload.value.claimId : undefined;

  for (let attempt = 1; ; attempt += 1) {
    try {
      return await runInTransaction(async (session) => {
        const now = new Date();
        await WebhookDelivery.create([{ source: SOURCE, deliveryId, receivedAt: now }], { session });

        const audit = (entry) =>
          recordAudit(
            {
              kind: 'FRAUD_SIGNAL',
              actor: WEBHOOK_ACTOR,
              claimId: claimIdForAudit,
              ...entry,
              details: { deliveryId, signedAt, score: payload.ok ? payload.value.score : undefined, ...entry.details },
            },
            session,
          );

        if (!payload.ok) {
          await audit({ outcome: 'REFUSED', reason: 'INVALID_PAYLOAD', httpStatus: 400, details: { message: payload.message } });
          return { statusCode: 400, body: errorBody('INVALID_INPUT', payload.message) };
        }

        const { claimId, score } = payload.value;
        const claim = await Claim.findById(claimId).session(session).lean();
        if (!claim) {
          await audit({ outcome: 'REFUSED', reason: 'CLAIM_NOT_FOUND', httpStatus: 404 });
          return { statusCode: 404, body: errorBody('CLAIM_NOT_FOUND', 'Claim not found') };
        }

        const result = await applySignal({ claim, score, deliveryId, signedAt, now, session });
        await audit({
          outcome: 'APPLIED',
          reason: result.action,
          httpStatus: 200,
          details: {
            claimStatusBefore: claim.status,
            claimStatusAfter: result.claimStatus,
            payoutId: result.payout ? result.payout.id : undefined,
            alertId: result.alertId,
          },
        });
        return {
          statusCode: 200,
          body: {
            claimId,
            score,
            action: result.action,
            claimStatus: result.claimStatus,
            payout: result.payout,
            alertId: result.alertId,
          },
        };
      });
    } catch (err) {
      if (isDuplicateKeyError(err, 'cds_webhook_source_delivery_unique')) {
        await recordAudit({
          kind: 'FRAUD_SIGNAL',
          outcome: 'REFUSED',
          reason: 'DELIVERY_ALREADY_SEEN',
          httpStatus: 401,
          claimId: claimIdForAudit,
          actor: WEBHOOK_ACTOR,
          details: { deliveryId, signedAt },
        });
        return { statusCode: 401, body: errorBody('UNAUTHORIZED', 'Webhook delivery rejected') };
      }
      if (err instanceof ClaimChangedConcurrently && attempt < MAX_ATTEMPTS) continue;
      throw err;
    }
  }
}

async function applySignal({ claim, score, deliveryId, signedAt, now, session }) {
  const high = score >= FRAUD_THRESHOLD;
  const scoreEntry = { score, receivedAt: now, deliveryId, signedAt, claimStatusAtReceipt: claim.status };
  const update = { $push: { fraudScores: scoreEntry } };
  let action = 'SCORE_RECORDED';
  let claimStatus = claim.status;
  let payout = null;
  let alertId;

  if (high && claim.status === 'PENDING') {
    action = 'CLAIM_REJECTED';
    claimStatus = 'REJECTED';
    update.$set = {
      status: 'REJECTED',
      decision: {
        outcome: 'REJECTED',
        reason: 'FRAUD_SUSPECTED',
        decidedBy: { type: 'SYSTEM', system: 'fraud-score-webhook' },
        decidedAt: now,
      },
    };
  } else if (high && (claim.status === 'APPROVED' || claim.status === 'FLAGGED_FOR_REVIEW')) {
    // Late signal: money may already be on its way. Hold it and tell a human.
    ({ payout, alertId } = await holdPayoutAndAlert({ claim, score, deliveryId, now, session }));
    action = claim.status === 'APPROVED' ? 'PAYOUT_HELD' : 'ALERT_RAISED';
    if (claim.status === 'APPROVED') {
      claimStatus = 'FLAGGED_FOR_REVIEW';
      update.$set = { status: 'FLAGGED_FOR_REVIEW', flaggedForReviewAt: now };
    }
  }

  const written = await Claim.updateOne({ _id: claim._id, status: claim.status }, update, {
    session,
    runValidators: true,
  });
  if (written.matchedCount !== 1) throw new ClaimChangedConcurrently();

  return { action, claimStatus, payout, alertId };
}

async function holdPayoutAndAlert({ claim, score, deliveryId, now, session }) {
  const payout = await Payout.findOne({ claimId: claim._id }).session(session).lean();

  const message = payout
    ? `Fraud score ${score} arrived after claim was ${claim.status}; payout ${payout._id} is on hold pending review`
    : `Fraud score ${score} arrived after claim was ${claim.status}, but no payout record was found; investigate`;
  const [alert] = await Alert.create(
    [{
      type: 'LATE_FRAUD_SIGNAL',
      claimId: claim._id,
      payoutId: payout ? payout._id : undefined,
      score,
      deliveryId,
      claimStatusAtSignal: claim.status,
      message,
    }],
    { session },
  );

  if (!payout) return { payout: null, alertId: String(alert._id) };

  if (payout.status !== 'ON_HOLD') {
    const held = await Payout.updateOne(
      { _id: payout._id, status: payout.status },
      { $set: { status: 'ON_HOLD', hold: { reason: 'LATE_FRAUD_SIGNAL', heldAt: now, alertId: alert._id } } },
      { session, runValidators: true },
    );
    if (held.matchedCount !== 1) throw new ClaimChangedConcurrently();
  }
  const current = await Payout.findById(payout._id).session(session).lean();
  return { payout: serializePayout(current), alertId: String(alert._id) };
}

module.exports = { processFraudSignal, WEBHOOK_SOURCE: SOURCE };
