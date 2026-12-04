'use strict';

const mongoose = require('mongoose');
const { Claim, CLAIM_STATUS, REJECTION_REASON } = require('../models/Claim');
const { Payout } = require('../models/Payout');
const { notFound, conflict } = require('../errors');

const FRAUD_SCORE_THRESHOLD = 0.8;
const FRAUD_WEBHOOK_ACTOR = 'fraud-score-webhook';

/**
 * Applies an adjuster's decision to a PENDING claim.
 *
 * The status change and the payout are written in one transaction, so an
 * approved claim never exists without its payout (and vice versa). The update
 * is conditional on status === PENDING, so two concurrent decisions (or a
 * decision racing the fraud webhook) cannot both succeed.
 */
async function decideClaim({ claimId, decision, adjusterId, now = () => new Date() }) {
  return mongoose.connection.transaction(async (session) => {
    const set = {
      status: decision,
      decision: { actorType: 'ADJUSTER', actorId: adjusterId, decidedAt: now() },
    };
    if (decision === CLAIM_STATUS.REJECTED) {
      set.rejectionReason = REJECTION_REASON.ADJUSTER_DECISION;
    }

    const claim = await Claim.findOneAndUpdate(
      { _id: claimId, status: CLAIM_STATUS.PENDING },
      { $set: set },
      { new: true, session, runValidators: true }
    );

    if (!claim) {
      const existing = await Claim.findById(claimId).session(session).lean();
      if (!existing) throw notFound(`Claim ${claimId} not found`);
      throw conflict(`Claim ${claimId} is ${existing.status}; only PENDING claims can be decided`, {
        currentStatus: existing.status,
      });
    }

    let payout = null;
    if (decision === CLAIM_STATUS.APPROVED) {
      [payout] = await Payout.create(
        [{ claimId: claim._id, amount: claim.amount, currency: claim.currency, approvedBy: adjusterId }],
        { session }
      );
    }

    return { claim, payout };
  });
}

/**
 * Handles a fraud score for a claim. Scores >= 0.8 reject a claim that is
 * still PENDING; anything else is acknowledged without changing the claim.
 * Redelivery of the same webhook is safe: the second call finds the claim no
 * longer PENDING and does nothing.
 */
async function applyFraudScore({ claimId, score, now = () => new Date() }) {
  const exceedsThreshold = score >= FRAUD_SCORE_THRESHOLD;

  if (exceedsThreshold) {
    const claim = await Claim.findOneAndUpdate(
      { _id: claimId, status: CLAIM_STATUS.PENDING },
      {
        $set: {
          status: CLAIM_STATUS.REJECTED,
          rejectionReason: REJECTION_REASON.FRAUD_SUSPECTED,
          decision: { actorType: 'SYSTEM', actorId: FRAUD_WEBHOOK_ACTOR, decidedAt: now(), fraudScore: score },
        },
      },
      { new: true, runValidators: true }
    );
    if (claim) return { action: 'REJECTED', claim };
  }

  const existing = await Claim.findById(claimId);
  if (!existing) throw notFound(`Claim ${claimId} not found`);

  return {
    action: 'NONE',
    reason: exceedsThreshold ? 'CLAIM_NOT_PENDING' : 'BELOW_THRESHOLD',
    claim: existing,
  };
}

module.exports = { decideClaim, applyFraudScore, FRAUD_SCORE_THRESHOLD, FRAUD_WEBHOOK_ACTOR };
