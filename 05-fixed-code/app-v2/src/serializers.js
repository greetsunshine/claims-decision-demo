'use strict';

function id(value) {
  return value === undefined || value === null ? null : String(value);
}

function iso(value) {
  return value ? new Date(value).toISOString() : null;
}

function serializeActor(actor) {
  if (!actor) return null;
  return actor.type === 'USER'
    ? { type: 'USER', userId: actor.userId, name: actor.name ?? null }
    : { type: 'SYSTEM', system: actor.system };
}

function serializeClaim(claim) {
  return {
    id: id(claim._id),
    status: claim.status,
    amountPaise: claim.amountPaise,
    currency: claim.currency,
    decision: claim.decision
      ? {
          outcome: claim.decision.outcome,
          reason: claim.decision.reason ?? null,
          decidedBy: serializeActor(claim.decision.decidedBy),
          decidedAt: iso(claim.decision.decidedAt),
        }
      : null,
    fraudScores: (claim.fraudScores || []).map((s) => ({
      score: s.score,
      receivedAt: iso(s.receivedAt),
      deliveryId: s.deliveryId,
      claimStatusAtReceipt: s.claimStatusAtReceipt,
    })),
    flaggedForReviewAt: iso(claim.flaggedForReviewAt),
  };
}

function serializePayout(payout) {
  if (!payout) return null;
  return {
    id: id(payout._id),
    claimId: id(payout.claimId),
    amountPaise: payout.amountPaise,
    currency: payout.currency,
    status: payout.status,
    hold: payout.hold && payout.hold.reason
      ? { reason: payout.hold.reason, heldAt: iso(payout.hold.heldAt), alertId: id(payout.hold.alertId) }
      : null,
    createdAt: iso(payout.createdAt),
  };
}

module.exports = { serializeClaim, serializePayout };
