'use strict';

const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { createApp } = require('../src/app');
const { Claim } = require('../src/models/claim');
const { Payout } = require('../src/models/payout');
const { FRAUD_WEBHOOK_ACTOR } = require('../src/services/claimDecisionService');
const { startDb, clearDb, stopDb, createClaim } = require('./helpers/db');

const app = createApp();
const UNKNOWN_ID = '65a1b2c3d4e5f60718293a4b';

function sendScore(body) {
  return request(app).post('/webhooks/fraud-score').send(body);
}

describe('POST /webhooks/fraud-score', () => {
  before(startDb);
  after(stopDb);
  beforeEach(clearDb);

  describe('PENDING claims', () => {
    for (const score of [0.8, 0.95, 1]) {
      it(`rejects the claim as FRAUD_SUSPECTED for score ${score}`, async () => {
        const claim = await createClaim();
        const startedAt = Date.now();

        const res = await sendScore({ claimId: claim.id, score });

        assert.equal(res.status, 200);
        assert.equal(res.body.action, 'REJECTED');
        const stored = await Claim.findById(claim.id).lean();
        assert.equal(stored.status, 'REJECTED');
        assert.equal(stored.rejectionReason, 'FRAUD_SUSPECTED');
        assert.equal(stored.fraudScore, score);
        assert.equal(stored.decidedBy, FRAUD_WEBHOOK_ACTOR);
        assert.ok(stored.decidedAt.getTime() >= startedAt && stored.decidedAt.getTime() <= Date.now());
        assert.equal(await Payout.countDocuments(), 0);
      });
    }

    for (const score of [0, 0.5, 0.79, 0.7999999]) {
      it(`leaves the claim PENDING for score ${score}`, async () => {
        const claim = await createClaim();

        const res = await sendScore({ claimId: claim.id, score });

        assert.equal(res.status, 200);
        assert.equal(res.body.action, 'NONE');
        const stored = await Claim.findById(claim.id).lean();
        assert.equal(stored.status, 'PENDING');
        assert.equal(stored.rejectionReason, null);
        assert.equal(stored.decidedBy, null);
        assert.equal(stored.decidedAt, null);
      });
    }

    it('is idempotent when the same high score is delivered twice', async () => {
      const claim = await createClaim();
      const first = await sendScore({ claimId: claim.id, score: 0.9 });
      const firstDecidedAt = (await Claim.findById(claim.id).lean()).decidedAt;

      const second = await sendScore({ claimId: claim.id, score: 0.9 });

      assert.equal(first.body.action, 'REJECTED');
      assert.equal(second.status, 200);
      assert.equal(second.body.action, 'NONE');
      assert.equal((await Claim.findById(claim.id).lean()).decidedAt.getTime(), firstDecidedAt.getTime());
    });

    it('blocks a later adjuster decision once the claim is rejected for fraud', async () => {
      const claim = await createClaim();
      await sendScore({ claimId: claim.id, score: 0.85 });

      const res = await request(app)
        .post(`/claims/${claim.id}/decision`)
        .send({ decision: 'APPROVED', adjusterId: 'adj-1' });

      assert.equal(res.status, 409);
      assert.equal(await Payout.countDocuments(), 0);
    });
  });

  describe('claims that are no longer PENDING', () => {
    it('does not touch an APPROVED claim or its payout, even for a high score', async () => {
      const claim = await createClaim();
      await request(app).post(`/claims/${claim.id}/decision`).send({ decision: 'APPROVED', adjusterId: 'adj-1' });
      const before = await Claim.findById(claim.id).lean();

      const res = await sendScore({ claimId: claim.id, score: 0.99 });

      assert.equal(res.status, 200);
      assert.equal(res.body.action, 'NONE');
      const stored = await Claim.findById(claim.id).lean();
      assert.equal(stored.status, 'APPROVED');
      assert.equal(stored.rejectionReason, null);
      assert.equal(stored.fraudScore, null);
      assert.equal(stored.decidedBy, 'adj-1');
      assert.equal(stored.decidedAt.getTime(), before.decidedAt.getTime());
      assert.equal(await Payout.countDocuments({ claimId: claim._id }), 1);
    });

    it('does not overwrite an adjuster rejection with FRAUD_SUSPECTED', async () => {
      const claim = await createClaim();
      await request(app).post(`/claims/${claim.id}/decision`).send({ decision: 'REJECTED', adjusterId: 'adj-2' });

      const res = await sendScore({ claimId: claim.id, score: 0.99 });

      assert.equal(res.body.action, 'NONE');
      const stored = await Claim.findById(claim.id).lean();
      assert.equal(stored.status, 'REJECTED');
      assert.equal(stored.rejectionReason, null);
      assert.equal(stored.decidedBy, 'adj-2');
    });
  });

  describe('racing an adjuster approval', () => {
    it('never ends with a fraud-rejected claim that has a payout', async () => {
      for (let round = 0; round < 10; round += 1) {
        await clearDb();
        const claim = await createClaim();

        const [approve, webhook] = await Promise.all([
          request(app).post(`/claims/${claim.id}/decision`).send({ decision: 'APPROVED', adjusterId: 'adj-1' }),
          sendScore({ claimId: claim.id, score: 0.9 }),
        ]);

        const stored = await Claim.findById(claim.id).lean();
        const payouts = await Payout.countDocuments({ claimId: claim._id });
        if (stored.status === 'APPROVED') {
          assert.equal(approve.status, 200);
          assert.equal(webhook.body.action, 'NONE');
          assert.equal(payouts, 1);
        } else {
          assert.equal(stored.status, 'REJECTED');
          assert.equal(stored.rejectionReason, 'FRAUD_SUSPECTED');
          assert.equal(webhook.body.action, 'REJECTED');
          assert.equal(approve.status, 409);
          assert.equal(payouts, 0);
        }
      }
    });
  });

  describe('unknown claims', () => {
    for (const score of [0.1, 0.9]) {
      it(`returns 404 for score ${score}`, async () => {
        const res = await sendScore({ claimId: UNKNOWN_ID, score });
        assert.equal(res.status, 404);
        assert.equal(res.body.error.code, 'NOT_FOUND');
      });
    }
  });

  describe('invalid input', () => {
    const invalidBodies = {
      'no body': undefined,
      'missing claimId': { score: 0.9 },
      'malformed claimId': { claimId: 'claim-123', score: 0.9 },
      'missing score': { claimId: UNKNOWN_ID },
      'string score': { claimId: UNKNOWN_ID, score: '0.9' },
      'score above 1': { claimId: UNKNOWN_ID, score: 80 },
      'negative score': { claimId: UNKNOWN_ID, score: -1 },
    };
    for (const [name, body] of Object.entries(invalidBodies)) {
      it(`returns 400 for ${name}`, async () => {
        const res = await sendScore(body);
        assert.equal(res.status, 400);
        assert.equal(res.body.error.code, 'INVALID_INPUT');
      });
    }

    it('returns 400 and leaves the claim PENDING when the score is out of range', async () => {
      const claim = await createClaim();
      const res = await sendScore({ claimId: claim.id, score: 1.5 });
      assert.equal(res.status, 400);
      assert.equal((await Claim.findById(claim.id).lean()).status, 'PENDING');
    });

    it('returns 400 for malformed JSON', async () => {
      const res = await request(app)
        .post('/webhooks/fraud-score')
        .set('Content-Type', 'application/json')
        .send('{"claimId":');
      assert.equal(res.status, 400);
    });
  });
});
