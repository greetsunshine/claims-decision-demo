'use strict';

const mongoose = require('mongoose');

const alertSchema = new mongoose.Schema(
  {
    type: { type: String, enum: ['LATE_FRAUD_SIGNAL'], required: true },
    status: { type: String, enum: ['OPEN', 'RESOLVED'], required: true, default: 'OPEN' },
    claimId: { type: mongoose.Schema.Types.ObjectId, ref: 'Claim', required: true },
    payoutId: { type: mongoose.Schema.Types.ObjectId, ref: 'Payout' },
    score: { type: Number, required: true },
    deliveryId: { type: String, required: true },
    claimStatusAtSignal: { type: String, required: true },
    message: { type: String, required: true },
  },
  { timestamps: true, strict: 'throw' },
);

alertSchema.index({ status: 1, createdAt: -1 }, { name: 'cds_alerts_status_createdAt' });
alertSchema.index({ claimId: 1, createdAt: -1 }, { name: 'cds_alerts_claimId_createdAt' });

const Alert = mongoose.models.Alert || mongoose.model('Alert', alertSchema, 'alerts');

module.exports = { Alert };
