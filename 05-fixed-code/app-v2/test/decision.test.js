'use strict';

const { describe, test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const h = require('./helpers');

const { Claim, Payout, IdempotencyRecord } = h.models;

describe('POST /claims/:id/decision', () => {
  let replSet;
  let app;

  before(async () => {
    replSet = await h.startDb('decision_test');
    app = h.makeApp();
  });
  after(() => h.stopDb(replSet));
  beforeEach(() => h.resetDb());

  describe('deciding a PENDING claim', () => {
    test('approval moves the claim to APPROVED and creates a payout for the claim amount', async () => {
      const claim = await h.createClaim({ amountPaise: 4_999_999 });
      const res = await h.decide(app, claim.id, 'APPROVED');

      assert.equal(res.status, 200);
      assert.equal(res.body.claim.status, 'APPROVED');
      assert.equal(res.body.payout.amountPaise, 4_999_999);
      assert.equal(res.body.payout.currency, 'INR');
      assert.equal(res.body.payout.status, 'SCHEDULED');

      const payouts = await Payout.find({ claimId: claim._id }).lean();
      assert.equal(payouts.length, 1);
      assert.equal(payouts[0].amountPaise, 4_999_999);
      assert.equal(payouts[0].currency, 'INR');
      assert.equal(payouts[0].approvedBy.userId, 'adj-001');
    });

    test('rejection moves the claim to REJECTED and creates no payout', async () => {
      const claim = await h.createClaim();
      const res = await h.decide(app, claim.id, 'REJECTED');

      assert.equal(res.status, 200);
      assert.equal(res.body.claim.status, 'REJECTED');
      assert.equal(res.body.payout, null);
      assert.equal(await Payout.countDocuments({ claimId: claim._id }), 0);
    });

    test('records who decided (from the token) and when', async () => {
      const claim = await h.createClaim();
      const token = h.makeToken({ sub: 'adj-042', name: 'Meera Nair' });
      const before = Date.now();
      const res = await h.decide(app, claim.id, 'APPROVED', { token });
      const after = Date.now();

      assert.equal(res.status, 200);
      const stored = await Claim.findById(claim._id).lean();
      assert.equal(stored.decision.outcome, 'APPROVED');
      assert.deepEqual(stored.decision.decidedBy, { type: 'USER', userId: 'adj-042', name: 'Meera Nair' });
      const decidedAt = stored.decision.decidedAt.getTime();
      assert.ok(decidedAt >= before && decidedAt <= after, 'decidedAt is the time of the request');
      assert.deepEqual(res.body.claim.decision.decidedBy, { type: 'USER', userId: 'adj-042', name: 'Meera Nair' });
    });

    test('identity in the request body is refused, not trusted', async () => {
      const claim = await h.createClaim();
      const res = await h.decide(app, claim.id, null, {
        body: JSON.stringify({ decision: 'APPROVED', adjusterId: 'someone-else', decidedBy: 'x' }),
      });
      assert.equal(res.status, 400);
      assert.equal((await Claim.findById(claim._id).lean()).status, 'PENDING');
    });
  });

  describe('only PENDING claims can be decided', () => {
    for (const status of ['APPROVED', 'REJECTED', 'FLAGGED_FOR_REVIEW']) {
      test(`a ${status} claim is refused with 409 and left unchanged`, async () => {
        const claim = await h.createClaim({ status });
        const res = await h.decide(app, claim.id, status === 'REJECTED' ? 'APPROVED' : 'REJECTED');
        assert.equal(res.status, 409);
        assert.equal(res.body.error.code, 'CLAIM_NOT_PENDING');
        const stored = await Claim.findById(claim._id).lean();
        assert.equal(stored.status, status);
        assert.equal(stored.decision, undefined);
        assert.equal(await Payout.countDocuments({}), 0);
      });
    }

    test('a second decision with a new key is refused; the first stands', async () => {
      const claim = await h.createClaim();
      assert.equal((await h.decide(app, claim.id, 'APPROVED')).status, 200);
      const second = await h.decide(app, claim.id, 'REJECTED', { token: h.makeToken({ sub: 'adj-002' }) });
      assert.equal(second.status, 409);
      const stored = await Claim.findById(claim._id).lean();
      assert.equal(stored.status, 'APPROVED');
      assert.equal(stored.decision.decidedBy.userId, 'adj-001');
      assert.equal(await Payout.countDocuments({ claimId: claim._id }), 1);
    });

    test('concurrent decisions on one claim: exactly one wins, exactly one payout', async () => {
      const claim = await h.createClaim();
      const responses = await Promise.all(
        Array.from({ length: 8 }, (_, i) =>
          h.decide(app, claim.id, i % 2 ? 'REJECTED' : 'APPROVED', { token: h.makeToken({ sub: `adj-${i}` }) }),
        ),
      );
      const statuses = responses.map((r) => r.status).sort();
      assert.deepEqual(statuses, [200, 409, 409, 409, 409, 409, 409, 409]);

      const winner = responses.find((r) => r.status === 200).body.claim;
      const stored = await Claim.findById(claim._id).lean();
      assert.equal(stored.status, winner.status);
      assert.equal(await Payout.countDocuments({ claimId: claim._id }), winner.status === 'APPROVED' ? 1 : 0);
    });
  });

  describe('money', () => {
    test('a claim stored in another currency cannot be approved (422) and gets no payout', async () => {
      const id = await h.insertRawClaim({ amountPaise: 10_000, currency: 'USD' });
      const res = await h.decide(app, id, 'APPROVED');
      assert.equal(res.status, 422);
      assert.equal(res.body.error.code, 'UNSUPPORTED_CLAIM_AMOUNT');
      assert.equal((await Claim.collection.findOne({ _id: id })).status, 'PENDING');
      assert.equal(await Payout.countDocuments({}), 0);
    });

    test('a claim with a fractional amount cannot be approved', async () => {
      const id = await h.insertRawClaim({ amountPaise: 100.5, currency: 'INR' });
      assert.equal((await h.decide(app, id, 'APPROVED')).status, 422);
      assert.equal(await Payout.countDocuments({}), 0);
    });

    test('such a claim can still be rejected: no money moves', async () => {
      const id = await h.insertRawClaim({ amountPaise: 10_000, currency: 'USD' });
      const res = await h.decide(app, id, 'REJECTED');
      assert.equal(res.status, 200);
      assert.equal(res.body.claim.status, 'REJECTED');
    });
  });

  describe('approval and payout are one transaction', () => {
    test('if the payout cannot be written, the claim stays PENDING and the key is not consumed', async () => {
      const claim = await h.createClaim();
      // A stray payout row makes the unique (claimId) insert fail mid-transaction.
      const strayId = new mongoose.Types.ObjectId();
      await Payout.collection.insertOne({ _id: strayId, claimId: claim._id, amountPaise: 1, currency: 'INR', status: 'SCHEDULED' });

      const res = await h.quietly(() => h.decide(app, claim.id, 'APPROVED', { key: 'k-rollback' }));
      assert.equal(res.status, 500);

      const stored = await Claim.findById(claim._id).lean();
      assert.equal(stored.status, 'PENDING');
      assert.equal(stored.decision, undefined);
      assert.equal(await IdempotencyRecord.countDocuments({}), 0);
      const applied = await h.auditEntries({ kind: 'DECISION_ATTEMPT', outcome: 'APPLIED' });
      assert.equal(applied.length, 0, 'no audit entry claims the decision was applied');

      // Once the cause is fixed, a retry with the same key goes through.
      await Payout.collection.deleteOne({ _id: strayId });
      const retry = await h.decide(app, claim.id, 'APPROVED', { key: 'k-rollback' });
      assert.equal(retry.status, 200);
      assert.equal(await Payout.countDocuments({ claimId: claim._id }), 1);
    });
  });

  describe('unknown claims and invalid input', () => {
    test('an unknown claim returns 404', async () => {
      const res = await h.decide(app, new mongoose.Types.ObjectId().toString(), 'APPROVED');
      assert.equal(res.status, 404);
      assert.equal(res.body.error.code, 'CLAIM_NOT_FOUND');
    });

    test('a malformed claim id returns 400', async () => {
      const res = await h.decide(app, 'not-a-claim-id', 'APPROVED');
      assert.equal(res.status, 400);
    });

    const badBodies = {
      'lower-case decision': JSON.stringify({ decision: 'approved' }),
      'PENDING as a decision': JSON.stringify({ decision: 'PENDING' }),
      'missing decision': JSON.stringify({}),
      'array body': JSON.stringify(['APPROVED']),
      'malformed JSON': '{"decision": ',
      'empty body': '',
    };
    for (const [label, body] of Object.entries(badBodies)) {
      test(`${label} returns 400`, async () => {
        const claim = await h.createClaim();
        const res = await h.decide(app, claim.id, null, { body });
        assert.equal(res.status, 400);
        assert.equal(res.body.error.code, 'INVALID_INPUT');
        assert.equal((await Claim.findById(claim._id).lean()).status, 'PENDING');
      });
    }

    test('missing Idempotency-Key returns 400', async () => {
      const claim = await h.createClaim();
      const res = await h.decide(app, claim.id, 'APPROVED', { key: null });
      assert.equal(res.status, 400);
      assert.match(res.body.error.message, /Idempotency-Key/);
    });

    test('an oversized body returns 413', async () => {
      const claim = await h.createClaim();
      const res = await h.decide(app, claim.id, null, { body: JSON.stringify({ decision: 'APPROVED', pad: 'x'.repeat(20_000) }) });
      assert.equal(res.status, 413);
      assert.equal((await Claim.findById(claim._id).lean()).status, 'PENDING');
    });
  });

  describe('authentication and authorisation', () => {
    test('no token returns 401', async () => {
      const claim = await h.createClaim();
      const res = await h.decide(app, claim.id, 'APPROVED', { token: null });
      assert.equal(res.status, 401);
      assert.equal(res.headers['www-authenticate'], 'Bearer');
    });

    test('a forged, expired or unsigned token returns 401', async () => {
      const claim = await h.createClaim();
      const encode = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
      const tokens = [
        h.makeToken({ secret: 'attacker-secret-0123456789abcdef0123456' }),
        h.makeToken({ expiresIn: -1 }),
        `${encode({ alg: 'none' })}.${encode({ sub: 'x', roles: ['adjuster'], exp: 9999999999 })}.x`,
      ];
      for (const token of tokens) {
        assert.equal((await h.decide(app, claim.id, 'APPROVED', { token })).status, 401);
      }
      assert.equal((await Claim.findById(claim._id).lean()).status, 'PENDING');
    });

    test('a user without the adjuster role gets 403', async () => {
      const claim = await h.createClaim();
      const res = await h.decide(app, claim.id, 'APPROVED', { token: h.makeToken({ roles: ['claims-viewer'] }) });
      assert.equal(res.status, 403);
      assert.equal((await Claim.findById(claim._id).lean()).status, 'PENDING');
    });

    test('auth is checked before input: an anonymous request with a bad body gets 401', async () => {
      const res = await h.decide(app, 'junk', null, { token: null, body: '{' });
      assert.equal(res.status, 401);
    });
  });
});
