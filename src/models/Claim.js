'use strict';

const mongoose = require('mongoose');

const CLAIM_STATUS = Object.freeze({
  PENDING: 'PENDING',
  APPROVED: 'APPROVED',
  REJECTED: 'REJECTED',
});

const REJECTION_REASON = Object.freeze({
  ADJUSTER_DECISION: 'ADJUSTER_DECISION',
  FRAUD_SUSPECTED: 'FRAUD_SUSPECTED',
});

// Who made the decision. Adjuster decisions carry the adjusterId; automated
// decisions (fraud webhook) are recorded as a system actor.
const decisionSchema = new mongoose.Schema(
  {
    actorType: { type: String, enum: ['ADJUSTER', 'SYSTEM'], required: true },
    actorId: { type: String, required: true },
    decidedAt: { type: Date, required: true },
    fraudScore: { type: Number },
  },
  { _id: false }
);

const claimSchema = new mongoose.Schema(
  {
    // Amount in minor currency units (e.g. cents) to avoid floating-point money.
    amount: {
      type: Number,
      required: true,
      min: 0,
      validate: { validator: Number.isInteger, message: 'amount must be an integer number of minor units' },
    },
    currency: { type: String, required: true, default: 'USD' },
    status: {
      type: String,
      enum: Object.values(CLAIM_STATUS),
      default: CLAIM_STATUS.PENDING,
      required: true,
    },
    rejectionReason: { type: String, enum: Object.values(REJECTION_REASON) },
    decision: { type: decisionSchema },
  },
  { timestamps: true }
);

const Claim = mongoose.models.Claim || mongoose.model('Claim', claimSchema);

module.exports = { Claim, CLAIM_STATUS, REJECTION_REASON };
