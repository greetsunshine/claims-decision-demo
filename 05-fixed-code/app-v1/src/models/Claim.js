const mongoose = require('mongoose');

const CLAIM_STATUSES = ['PENDING', 'APPROVED', 'REJECTED'];
const REJECTION_REASONS = ['ADJUSTER_DECISION', 'FRAUD_SUSPECTED'];

const claimSchema = new mongoose.Schema(
  {
    // Money is stored in integer minor units (cents) to avoid floating-point drift.
    amountCents: {
      type: Number,
      required: true,
      min: 0,
      validate: { validator: Number.isInteger, message: 'amountCents must be an integer' },
    },
    status: { type: String, enum: CLAIM_STATUSES, default: 'PENDING', required: true },
    decidedBy: { type: String, default: null },
    decidedAt: { type: Date, default: null },
    rejectionReason: { type: String, enum: [...REJECTION_REASONS, null], default: null },
    fraudScore: { type: Number, default: null },
  },
  { timestamps: true },
);

module.exports = {
  Claim: mongoose.models.Claim || mongoose.model('Claim', claimSchema),
  CLAIM_STATUSES,
  REJECTION_REASONS,
};
