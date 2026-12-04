'use strict';

const mongoose = require('mongoose');
const { moneyFields } = require('./money');

const PAYOUT_STATUSES = Object.freeze(['SCHEDULED', 'ON_HOLD']);

const payoutSchema = new mongoose.Schema(
  {
    claimId: { type: mongoose.Schema.Types.ObjectId, ref: 'Claim', required: true },
    ...moneyFields,
    status: { type: String, enum: PAYOUT_STATUSES, required: true, default: 'SCHEDULED' },
    approvedBy: {
      userId: { type: String, required: true },
      name: { type: String },
    },
    hold: {
      reason: { type: String },
      heldAt: { type: Date },
      alertId: { type: mongoose.Schema.Types.ObjectId, ref: 'Alert' },
    },
  },
  { timestamps: true, strict: 'throw' },
);

// One payout per claim, enforced by the database as well as by the transaction.
payoutSchema.index({ claimId: 1 }, { unique: true, name: 'cds_payouts_claimId_unique' });
payoutSchema.index({ status: 1, createdAt: -1 }, { name: 'cds_payouts_status_createdAt' });

const Payout = mongoose.models.Payout || mongoose.model('Payout', payoutSchema, 'payouts');

module.exports = { Payout, PAYOUT_STATUSES };
