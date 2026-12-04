'use strict';

const mongoose = require('mongoose');

const payoutSchema = new mongoose.Schema(
  {
    // Unique: a claim can be paid out at most once, even if application logic is bypassed.
    claimId: { type: mongoose.Schema.Types.ObjectId, ref: 'Claim', required: true, unique: true },
    amount: { type: Number, required: true, min: 0 },
    status: { type: String, enum: ['PENDING'], default: 'PENDING', required: true },
    createdBy: { type: String, required: true },
  },
  { timestamps: true },
);

const Payout = mongoose.models.Payout || mongoose.model('Payout', payoutSchema);

module.exports = { Payout };
