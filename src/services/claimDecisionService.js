'use strict';

const mongoose = require('mongoose');
const { Claim, CLAIM_STATUS, REJECTION_REASON } = require('../models/claim');
const { Payout } = require('../models/payout');
const { notFound, conflict } = require('../errors');

const FRAUD_SCORE_THRESHOLD = 0.8;
const FRAUD_WEBHOOK_ACTOR = 'system:fraud-score-webhook';

/**
 * Moves a claim out of PENDING, atomically. The status condition in the filter
 * means that when two decisions race, only one of them matches the document.
 * Returns the updated claim, or null if the claim is missing or not PENDING.
 */
function transitionPendingClaim(claimId, update, session) {
  return Claim.findOneAndUpdate(
    { _id: claimId, status: CLAIM_STATUS.PENDING },
    { $set: update },
    { returnDocument: 'after', session },
  );
}

/**
 * Applies an adjuster's decision. On approval the status change and the payout
 * are written in one transaction, so a claim is never APPROVED without a payout.
 */
async function decideClaim({ claimId, decision, adjusterId, now = new Date() }) {
  return mongoose.connection.transaction(async (session) => {
    const claim = await transitionPendingClaim(
      claimId,
      { status: decision, decidedBy: adjusterId, decidedAt: now },
      session,
    );

    if (!claim) {
      const existing = await Claim.findById(claimId, { status: 1 }, { session }).lean();
      if (!existing) throw notFound(`Claim ${claimId} not found`);
      throw conflict(`Claim ${claimId} is ${existing.status}; only PENDING claims can be decided`);
    }

    let payout = null;
    if (decision === CLAIM_STATUS.APPROVED) {
      [payout] = await Payout.create(
        [{ claimId: claim._id, amount: claim.amount, createdBy: adjusterId }],
        { session },
      );
    }

    return { claim, payout };
  });
}

/**
 * Handles a fraud score for a claim. Rejects the claim when the score is at or
 * above the threshold and the claim is still PENDING; otherwise changes nothing.
 * Returns { claim, action } where action is 'REJECTED' or 'NONE'.
 */
async function applyFraudScore({ claimId, score, now = new Date() }) {
  if (score >= FRAUD_SCORE_THRESHOLD) {
    const rejected = await transitionPendingClaim(claimId, {
      status: CLAIM_STATUS.REJECTED,
      rejectionReason: REJECTION_REASON.FRAUD_SUSPECTED,
      fraudScore: score,
      decidedBy: FRAUD_WEBHOOK_ACTOR,
      decidedAt: now,
    });
    if (rejected) return { claim: rejected, action: 'REJECTED' };
  }

  const claim = await Claim.findById(claimId);
  if (!claim) throw notFound(`Claim ${claimId} not found`);
  return { claim, action: 'NONE' };
}

module.exports = { decideClaim, applyFraudScore, FRAUD_SCORE_THRESHOLD, FRAUD_WEBHOOK_ACTOR };
