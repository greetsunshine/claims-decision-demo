'use strict';

const mongoose = require('mongoose');
const { moneyFields } = require('./money');

const CLAIM_STATUSES = Object.freeze(['PENDING', 'APPROVED', 'REJECTED', 'FLAGGED_FOR_REVIEW']);

const actorSchema = new mongoose.Schema(
  {
    type: { type: String, enum: ['USER', 'SYSTEM'], required: true },
    userId: { type: String },
    name: { type: String },
    system: { type: String },
  },
  { _id: false },
);

const decisionSchema = new mongoose.Schema(
  {
    outcome: { type: String, enum: ['APPROVED', 'REJECTED'], required: true },
    reason: { type: String },
    decidedBy: { type: actorSchema, required: true },
    decidedAt: { type: Date, required: true },
  },
  { _id: false },
);

const fraudScoreSchema = new mongoose.Schema(
  {
    score: { type: Number, required: true, min: 0, max: 1 },
    receivedAt: { type: Date, required: true },
    deliveryId: { type: String, required: true },
    signedAt: { type: Date, required: true },
    claimStatusAtReceipt: { type: String, enum: CLAIM_STATUSES, required: true },
  },
  { _id: false },
);

const claimSchema = new mongoose.Schema(
  {
    status: { type: String, enum: CLAIM_STATUSES, required: true, default: 'PENDING' },
    ...moneyFields,
    decision: { type: decisionSchema, default: undefined },
    fraudScores: { type: [fraudScoreSchema], default: [] },
    flaggedForReviewAt: { type: Date },
  },
  { timestamps: true, strict: 'throw' },
);

claimSchema.index({ status: 1, updatedAt: -1 }, { name: 'cds_claims_status_updatedAt' });

const Claim = mongoose.models.Claim || mongoose.model('Claim', claimSchema, 'claims');

module.exports = { Claim, CLAIM_STATUSES };
