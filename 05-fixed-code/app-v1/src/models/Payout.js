const mongoose = require('mongoose');

const payoutSchema = new mongoose.Schema(
  {
    // unique: a claim can never be paid out twice, even if two approvals race.
    claimId: { type: mongoose.Schema.Types.ObjectId, ref: 'Claim', required: true, unique: true },
    amountCents: { type: Number, required: true, min: 0 },
    status: { type: String, enum: ['PENDING', 'PAID', 'FAILED'], default: 'PENDING' },
  },
  { timestamps: true },
);

module.exports = { Payout: mongoose.models.Payout || mongoose.model('Payout', payoutSchema) };
