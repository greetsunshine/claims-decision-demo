'use strict';

function claimToJson(claim) {
  return {
    id: String(claim._id),
    status: claim.status,
    amount: claim.amount,
    currency: claim.currency,
    rejectionReason: claim.rejectionReason ?? null,
    decision: claim.decision
      ? {
          actorType: claim.decision.actorType,
          actorId: claim.decision.actorId,
          decidedAt: claim.decision.decidedAt,
          ...(claim.decision.fraudScore !== undefined && { fraudScore: claim.decision.fraudScore }),
        }
      : null,
  };
}

function payoutToJson(payout) {
  if (!payout) return null;
  return {
    id: String(payout._id),
    claimId: String(payout.claimId),
    amount: payout.amount,
    currency: payout.currency,
    status: payout.status,
    approvedBy: payout.approvedBy,
  };
}

module.exports = { claimToJson, payoutToJson };
