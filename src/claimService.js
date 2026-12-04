const mongoose = require('mongoose');
const { Claim } = require('./models/Claim');
const { Payout } = require('./models/Payout');
const { notFound, conflict } = require('./errors');

const FRAUD_THRESHOLD = 0.8;
const FRAUD_SYSTEM_ACTOR = 'system:fraud-score-webhook';

/**
 * Atomically moves a PENDING claim to a final state. The status filter in the
 * query is what prevents double decisions: if two requests race, only one
 * matches a PENDING document. Returns the updated claim, or null if the claim
 * exists but is no longer PENDING. Throws 404 if the claim does not exist.
 */
async function transitionFromPending(claimId, update, session) {
  const updated = await Claim.findOneAndUpdate(
    { _id: claimId, status: 'PENDING' },
    { $set: update },
    { returnDocument: 'after', session },
  );
  if (updated) return updated;

  const exists = await Claim.exists({ _id: claimId }).session(session ?? null);
  if (!exists) throw notFound('Claim not found');
  return null;
}

async function decideClaim(claimId, { decision, adjusterId }, now = new Date()) {
  const session = await mongoose.startSession();
  try {
    let result;
    // Status change and payout creation commit together or not at all, so an
    // APPROVED claim never exists without its payout.
    await session.withTransaction(async () => {
      const claim = await transitionFromPending(
        claimId,
        {
          status: decision,
          decidedBy: adjusterId,
          decidedAt: now,
          rejectionReason: decision === 'REJECTED' ? 'ADJUSTER_DECISION' : null,
        },
        session,
      );
      if (!claim) throw conflict('Only PENDING claims can be decided');

      let payout = null;
      if (decision === 'APPROVED') {
        [payout] = await Payout.create(
          [{ claimId: claim._id, amountCents: claim.amountCents }],
          { session },
        );
      }
      result = { claim, payout };
    });
    return result;
  } finally {
    await session.endSession();
  }
}

async function applyFraudScore(claimId, score, now = new Date()) {
  if (score < FRAUD_THRESHOLD) {
    const exists = await Claim.exists({ _id: claimId });
    if (!exists) throw notFound('Claim not found');
    return { action: 'NONE', claim: null };
  }

  const claim = await transitionFromPending(claimId, {
    status: 'REJECTED',
    rejectionReason: 'FRAUD_SUSPECTED',
    fraudScore: score,
    decidedBy: FRAUD_SYSTEM_ACTOR,
    decidedAt: now,
  });
  // Claim already decided: acknowledge without changing it, so the sender
  // does not retry a webhook that can never succeed.
  if (!claim) return { action: 'NONE', claim: null };
  return { action: 'REJECTED', claim };
}

module.exports = { decideClaim, applyFraudScore, FRAUD_THRESHOLD, FRAUD_SYSTEM_ACTOR };
