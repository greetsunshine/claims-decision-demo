'use strict';

const { describe, test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const h = require('./helpers');

const { Claim, Payout, IdempotencyRecord } = h.models;

describe('Idempotency-Key on decisions', () => {
  let replSet;
  let app;

  before(async () => {
    replSet = await h.startDb('idempotency_test');
    app = h.makeApp();
  });
  after(() => h.stopDb(replSet));
  beforeEach(() => h.resetDb());

  test('a retry with the same key returns the original response, not an error', async () => {
    const claim = await h.createClaim();
    const first = await h.decide(app, claim.id, 'APPROVED', { key: 'retry-1' });
    const retry = await h.decide(app, claim.id, 'APPROVED', { key: 'retry-1' });

    assert.equal(first.status, 200);
    assert.equal(retry.status, 200);
    assert.deepEqual(retry.body, first.body);
    assert.equal(retry.headers['idempotent-replayed'], 'true');
    assert.equal(first.headers['idempotent-replayed'], undefined);
    assert.equal(await Payout.countDocuments({ claimId: claim._id }), 1, 'no second payout');
  });

  test('the replay is the original response even after the claim has since changed', async () => {
    const claim = await h.createClaim();
    const first = await h.decide(app, claim.id, 'APPROVED', { key: 'k-later' });
    await Claim.updateOne({ _id: claim._id }, { $set: { status: 'FLAGGED_FOR_REVIEW' } });
    const retry = await h.decide(app, claim.id, 'APPROVED', { key: 'k-later' });
    assert.equal(retry.status, 200);
    assert.deepEqual(retry.body, first.body);
  });

  test('refusals are replayed too (a retried 404 stays a 404)', async () => {
    const unknown = new mongoose.Types.ObjectId().toString();
    const first = await h.decide(app, unknown, 'APPROVED', { key: 'k-404' });
    const retry = await h.decide(app, unknown, 'APPROVED', { key: 'k-404' });
    assert.equal(first.status, 404);
    assert.equal(retry.status, 404);
    assert.deepEqual(retry.body, first.body);
  });

  test('concurrent retries with one key: one decision, identical responses', async () => {
    const claim = await h.createClaim();
    const responses = await Promise.all(
      Array.from({ length: 6 }, () => h.decide(app, claim.id, 'APPROVED', { key: 'burst' })),
    );
    for (const res of responses) {
      assert.equal(res.status, 200);
      assert.deepEqual(res.body, responses[0].body);
    }
    assert.equal(await Payout.countDocuments({ claimId: claim._id }), 1);
    assert.equal(await IdempotencyRecord.countDocuments({}), 1);
  });

  test('reusing a key for a different request is refused with 422', async () => {
    const claim = await h.createClaim();
    await h.decide(app, claim.id, 'APPROVED', { key: 'k-reuse' });
    const otherDecision = await h.decide(app, claim.id, 'REJECTED', { key: 'k-reuse' });
    assert.equal(otherDecision.status, 422);
    assert.equal(otherDecision.body.error.code, 'IDEMPOTENCY_KEY_REUSED');

    const otherClaim = await h.createClaim();
    const otherTarget = await h.decide(app, otherClaim.id, 'APPROVED', { key: 'k-reuse' });
    assert.equal(otherTarget.status, 422);
    assert.equal((await Claim.findById(otherClaim._id).lean()).status, 'PENDING');
  });

  test('keys are scoped to the user: another adjuster using the same key is independent', async () => {
    const a = await h.createClaim();
    const b = await h.createClaim();
    const resA = await h.decide(app, a.id, 'APPROVED', { key: 'shared', token: h.makeToken({ sub: 'adj-a' }) });
    const resB = await h.decide(app, b.id, 'REJECTED', { key: 'shared', token: h.makeToken({ sub: 'adj-b' }) });
    assert.equal(resA.status, 200);
    assert.equal(resB.status, 200);
    assert.equal(resB.body.claim.status, 'REJECTED');
  });

  test('a stolen key cannot be replayed by another user to read the response', async () => {
    const claim = await h.createClaim();
    await h.decide(app, claim.id, 'APPROVED', { key: 'k-private', token: h.makeToken({ sub: 'adj-a' }) });
    const other = await h.decide(app, claim.id, 'APPROVED', { key: 'k-private', token: h.makeToken({ sub: 'adj-b' }) });
    assert.equal(other.status, 409, 'evaluated afresh for adj-b, not replayed');
    assert.equal(other.headers['idempotent-replayed'], undefined);
  });
});
