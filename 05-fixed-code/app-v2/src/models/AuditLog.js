'use strict';

const mongoose = require('mongoose');

/**
 * Append-only audit log. The model refuses every update, replace and delete
 * path Mongoose offers. Production should back this with a database role that
 * has only `insert` and `find` on the audit_log collection, because code that
 * talks to the raw driver can bypass Mongoose middleware.
 */
const auditLogSchema = new mongoose.Schema(
  {
    kind: { type: String, enum: ['DECISION_ATTEMPT', 'FRAUD_SIGNAL'], required: true, immutable: true },
    outcome: { type: String, enum: ['APPLIED', 'REFUSED', 'REPLAYED'], required: true, immutable: true },
    reason: { type: String, required: true, immutable: true },
    httpStatus: { type: Number, required: true, immutable: true },
    claimId: { type: String, immutable: true },
    actor: {
      type: { type: String, enum: ['USER', 'WEBHOOK', 'ANONYMOUS'], required: true, immutable: true },
      userId: { type: String, immutable: true },
      roles: { type: [String], default: undefined, immutable: true },
    },
    details: { type: mongoose.Schema.Types.Mixed, immutable: true },
    at: { type: Date, required: true, immutable: true },
  },
  { strict: 'throw', versionKey: false },
);

auditLogSchema.index({ claimId: 1, at: 1 }, { name: 'cds_audit_claimId_at' });
auditLogSchema.index({ kind: 1, at: -1 }, { name: 'cds_audit_kind_at' });

class AppendOnlyViolation extends Error {
  constructor(op) {
    super(`audit_log is append-only: ${op} is not allowed`);
    this.name = 'AppendOnlyViolation';
  }
}

const QUERY_MUTATIONS = [
  'updateOne', 'updateMany', 'replaceOne',
  'findOneAndUpdate', 'findOneAndReplace', 'findOneAndDelete',
  'deleteOne', 'deleteMany',
];
for (const op of QUERY_MUTATIONS) {
  auditLogSchema.pre(op, { query: true, document: false }, function refuse() {
    throw new AppendOnlyViolation(op);
  });
}
for (const op of ['updateOne', 'deleteOne']) {
  auditLogSchema.pre(op, { document: true, query: false }, function refuse() {
    throw new AppendOnlyViolation(op);
  });
}
// 'validate' runs before 'save', so this fires before any field-level error.
for (const hook of ['validate', 'save']) {
  auditLogSchema.pre(hook, function refuseResave() {
    if (!this.isNew) throw new AppendOnlyViolation('save of an existing entry');
  });
}
auditLogSchema.pre('bulkWrite', function refuseBulk(ops) {
  const allowed = Array.isArray(ops) && ops.every((op) => Object.keys(op).length === 1 && op.insertOne);
  if (!allowed) throw new AppendOnlyViolation('bulkWrite with non-insert operations');
});

const AuditLog = mongoose.models.AuditLog || mongoose.model('AuditLog', auditLogSchema, 'audit_log');

module.exports = { AuditLog, AppendOnlyViolation };
