'use strict';

const mongoose = require('mongoose');

const CLAIM_STATUS = Object.freeze({
  PENDING: 'PENDING',
  APPROVED: 'APPROVED',
  REJECTED: 'REJECTED',
});

const REJECTION_REASON = Object.freeze({
  FRAUD_SUSPECTED: 'FRAUD_SUSPECTED',
});

const claimSchema = new mongoose.Schema(
  {
    amount: { type: Number, required: true, min: 0 },
    status: {
      type: String,
      enum: Object.values(CLAIM_STATUS),
      default: CLAIM_STATUS.PENDING,
      required: true,
    },
    // Who decided the claim: an adjuster id, or a system actor such as the fraud webhook.
    decidedBy: { type: String, default: null },
    decidedAt: { type: Date, default: null },
    rejectionReason: { type: String, enum: [...Object.values(REJECTION_REASON), null], default: null },
    // Only set when the fraud webhook rejects the claim, as evidence for the rejection.
    fraudScore: { type: Number, default: null },
  },
  { timestamps: true },
);

const Claim = mongoose.models.Claim || mongoose.model('Claim', claimSchema);

module.exports = { Claim, CLAIM_STATUS, REJECTION_REASON };
