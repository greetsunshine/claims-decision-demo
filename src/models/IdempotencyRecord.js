'use strict';

const mongoose = require('mongoose');

const IDEMPOTENCY_TTL_SECONDS = 24 * 60 * 60;

/**
 * Stored outcome of a decision request, keyed by (user, Idempotency-Key).
 * Written in the same transaction as the decision itself, so a record exists
 * if and only if the decision's effects were committed.
 */
const idempotencyRecordSchema = new mongoose.Schema(
  {
    userId: { type: String, required: true },
    key: { type: String, required: true },
    requestHash: { type: String, required: true },
    claimId: { type: String, required: true },
    response: {
      statusCode: { type: Number, required: true },
      body: { type: mongoose.Schema.Types.Mixed, required: true },
    },
    createdAt: { type: Date, required: true },
  },
  { strict: 'throw', versionKey: false, minimize: false },
);

idempotencyRecordSchema.index({ userId: 1, key: 1 }, { unique: true, name: 'cds_idem_user_key_unique' });
idempotencyRecordSchema.index(
  { createdAt: 1 },
  { expireAfterSeconds: IDEMPOTENCY_TTL_SECONDS, name: 'cds_idem_createdAt_ttl' },
);

const IdempotencyRecord =
  mongoose.models.IdempotencyRecord ||
  mongoose.model('IdempotencyRecord', idempotencyRecordSchema, 'idempotency_records');

module.exports = { IdempotencyRecord, IDEMPOTENCY_TTL_SECONDS };
