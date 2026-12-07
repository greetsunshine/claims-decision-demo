'use strict';

const { describe, test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');
const { AppendOnlyViolation } = require('../src/models/AuditLog');

const { AuditLog } = h.models;

describe('audit log', () => {
  let replSet;
  let app;

  before(async () => {
    replSet = await h.startDb('audit_test');
    app = h.makeApp();
  });
  after(() => h.stopDb(replSet));
  beforeEach(() => h.resetDb());

  describe('every decision attempt is recorded, applied or refused', () => {
    test('applied, refused and replayed attempts each leave one entry', async () => {
      const claim = await h.createClaim();
      await h.decide(app, claim.id, 'APPROVED', { key: 'k1', token: h.makeToken({ sub: 'adj-9' }) });
      await h.decide(app, claim.id, 'APPROVED', { key: 'k1', token: h.makeToken({ sub: 'adj-9' }) });
      await h.decide(app, claim.id, 'REJECTED', { key: 'k2' });

      const entries = await h.auditEntries({ kind: 'DECISION_ATTEMPT', claimId: claim.id });
      assert.deepEqual(
        entries.map((e) => [e.outcome, e.reason, e.httpStatus]),
        [['APPLIED', 'APPROVED', 200], ['REPLAYED', 'IDEMPOTENT_REPLAY', 200], ['REFUSED', 'CLAIM_NOT_PENDING', 409]],
      );
      assert.deepEqual(entries[0].actor, { type: 'USER', userId: 'adj-9', roles: ['adjuster'] });
      assert.equal(entries[0].details.requestedDecision, 'APPROVED');
      assert.equal(entries[0].details.idempotencyKey, 'k1');
      assert.ok(entries[0].details.payoutId);
      assert.ok(entries[0].at instanceof Date);
    });

    test('unauthenticated, forbidden and invalid attempts are recorded', async () => {
      const claim = await h.createClaim();
      await h.decide(app, claim.id, 'APPROVED', { token: null });
      await h.decide(app, claim.id, 'APPROVED', { token: h.makeToken({ sub: 'viewer-1', roles: ['viewer'] }) });
      await h.decide(app, claim.id, null, { body: JSON.stringify({ decision: 'MAYBE' }) });
      await h.decide(app, claim.id, 'APPROVED', { key: null });

      const entries = await h.auditEntries({ kind: 'DECISION_ATTEMPT', claimId: claim.id });
      assert.deepEqual(
        entries.map((e) => [e.outcome, e.reason, e.httpStatus, e.actor.type]),
        [
          ['REFUSED', 'MISSING_TOKEN', 401, 'ANONYMOUS'],
          ['REFUSED', 'FORBIDDEN', 403, 'USER'],
          ['REFUSED', 'INVALID_INPUT', 400, 'USER'],
          ['REFUSED', 'INVALID_INPUT', 400, 'USER'],
        ],
      );
      assert.equal(entries[1].actor.userId, 'viewer-1');
    });

    test('unknown-claim and wrong-currency refusals are recorded', async () => {
      const unknown = '64b7f0c2a1b2c3d4e5f60718';
      await h.decide(app, unknown, 'APPROVED');
      const usd = await h.insertRawClaim({ amountPaise: 500, currency: 'USD' });
      await h.decide(app, usd, 'APPROVED');
      assert.equal((await h.auditEntries({ claimId: unknown }))[0].reason, 'CLAIM_NOT_FOUND');
      assert.equal((await h.auditEntries({ claimId: String(usd) }))[0].reason, 'UNSUPPORTED_CLAIM_AMOUNT');
    });
  });

  describe('every fraud signal is recorded, applied or refused', () => {
    test('applied signals record what they did', async () => {
      const claim = await h.createClaim();
      await h.sendFraudScore(app, { claimId: claim.id, score: 0.2 }, { deliveryId: 'd1' });
      await h.sendFraudScore(app, { claimId: claim.id, score: 0.9 }, { deliveryId: 'd2' });

      const entries = await h.auditEntries({ kind: 'FRAUD_SIGNAL', claimId: claim.id });
      assert.deepEqual(
        entries.map((e) => [e.outcome, e.reason, e.details.score, e.details.deliveryId]),
        [['APPLIED', 'SCORE_RECORDED', 0.2, 'd1'], ['APPLIED', 'CLAIM_REJECTED', 0.9, 'd2']],
      );
      assert.equal(entries[1].details.claimStatusBefore, 'PENDING');
      assert.equal(entries[1].details.claimStatusAfter, 'REJECTED');
    });

    test('a late signal records the alert and the held payout', async () => {
      const claim = await h.createClaim();
      await h.decide(app, claim.id, 'APPROVED');
      await h.sendFraudScore(app, { claimId: claim.id, score: 0.9 });
      const [entry] = await h.auditEntries({ kind: 'FRAUD_SIGNAL', claimId: claim.id });
      assert.equal(entry.reason, 'PAYOUT_HELD');
      assert.ok(entry.details.alertId);
      assert.ok(entry.details.payoutId);
    });

    test('refused signals are recorded: bad signature, stale, replayed, unknown claim, invalid', async () => {
      const claim = await h.createClaim();
      await h.sendFraudScore(app, { claimId: claim.id, score: 0.9 }, { omit: ['signature'], deliveryId: 'r1' });
      await h.sendFraudScore(app, { claimId: claim.id, score: 0.9 }, { timestamp: String(h.nowSeconds() - 600), deliveryId: 'r2' });
      await h.sendFraudScore(app, { claimId: claim.id, score: 0.1 }, { deliveryId: 'r3' });
      await h.sendFraudScore(app, { claimId: claim.id, score: 0.1 }, { deliveryId: 'r3' });
      await h.sendFraudScore(app, { claimId: '64b7f0c2a1b2c3d4e5f60718', score: 0.9 }, { deliveryId: 'r4' });
      await h.sendFraudScore(app, { claimId: claim.id, score: 7 }, { deliveryId: 'r5' });

      const entries = await h.auditEntries({ kind: 'FRAUD_SIGNAL' });
      assert.deepEqual(
        entries.map((e) => [e.details.deliveryId, e.outcome, e.reason, e.httpStatus]),
        [
          ['r1', 'REFUSED', 'MISSING_SIGNATURE', 401],
          ['r2', 'REFUSED', 'TIMESTAMP_OUT_OF_TOLERANCE', 401],
          ['r3', 'APPLIED', 'SCORE_RECORDED', 200],
          ['r3', 'REFUSED', 'DELIVERY_ALREADY_SEEN', 401],
          ['r4', 'REFUSED', 'CLAIM_NOT_FOUND', 404],
          ['r5', 'REFUSED', 'INVALID_PAYLOAD', 400],
        ],
      );
      // Unauthenticated bodies are never trusted enough to attribute to a claim.
      assert.equal(entries[0].claimId, undefined);
      assert.match(entries[0].details.bodySha256, /^[0-9a-f]{64}$/);
    });
  });

  describe('append-only', () => {
    async function oneEntry() {
      const claim = await h.createClaim();
      await h.decide(app, claim.id, 'REJECTED');
      return AuditLog.findOne({});
    }

    test('updates through the model are refused', async () => {
      await oneEntry();
      await assert.rejects(AuditLog.updateOne({}, { $set: { outcome: 'REFUSED' } }), AppendOnlyViolation);
      await assert.rejects(AuditLog.updateMany({}, { $set: { outcome: 'REFUSED' } }), AppendOnlyViolation);
      await assert.rejects(AuditLog.findOneAndUpdate({}, { $set: { reason: 'x' } }), AppendOnlyViolation);
      await assert.rejects(AuditLog.replaceOne({}, { reason: 'x' }), AppendOnlyViolation);
      await assert.rejects(AuditLog.findOneAndReplace({}, { reason: 'x' }), AppendOnlyViolation);
    });

    test('deletes through the model are refused', async () => {
      const entry = await oneEntry();
      await assert.rejects(AuditLog.deleteOne({}), AppendOnlyViolation);
      await assert.rejects(AuditLog.deleteMany({}), AppendOnlyViolation);
      await assert.rejects(AuditLog.findOneAndDelete({}), AppendOnlyViolation);
      await assert.rejects(entry.deleteOne(), AppendOnlyViolation);
      assert.equal(await AuditLog.countDocuments({}), 1);
    });

    test('re-saving or bulk-updating an existing entry is refused', async () => {
      const entry = await oneEntry();
      entry.reason = 'TAMPERED';
      await assert.rejects(entry.save(), AppendOnlyViolation);
      await assert.rejects(
        AuditLog.bulkWrite([{ updateOne: { filter: {}, update: { $set: { reason: 'x' } } } }]),
        AppendOnlyViolation,
      );
      const stored = await AuditLog.findById(entry._id).lean();
      assert.notEqual(stored.reason, 'TAMPERED');
    });
  });
});
