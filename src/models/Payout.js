'use strict';

const mongoose = require('mongoose');

const payoutSchema = new mongoose.Schema(
  {
    // Unique: a claim can never have more than one payout, even if the
    // application logic were bypassed or raced.
    claimId: { type: mongoose.Schema.Types.ObjectId, ref: 'Claim', required: true, unique: true },
    amount: { type: Number, required: true, min: 0 },
    currency: { type: String, required: true },
    status: { type: String, enum: ['PENDING', 'PAID', 'FAILED'], default: 'PENDING', required: true },
    approvedBy: { type: String, required: true },
  },
  { timestamps: true }
);

const Payout = mongoose.models.Payout || mongoose.model('Payout', payoutSchema);

module.exports = { Payout };
