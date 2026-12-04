'use strict';

const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { Claim } = require('../src/models/Claim');
const { Payout } = require('../src/models/Payout');
const { sign, SIGNATURE_HEADER } = require('../src/webhookSignature');
const {
  WEBHOOK_SECRET,
  startDb,
  stopDb,
  resetDb,
  buildApp,
  createClaim,
  postDecision,
  postFraudScore,
  newId,
} = require('./helpers');

describe('POST /webhooks/fraud-score', () => {
  let app;

  before(async () => {
    await startDb();
    app = buildApp();
  });
  after(stopDb);
  beforeEach(resetDb);

  describe('high scores on PENDING claims', () => {
    for (const score of [0.8, 0.95, 1]) {
      it(`rejects the claim with FRAUD_SUSPECTED at score ${score}`, async () => {
        const claim = await createClaim();
        const before = new Date();

        const res = await postFraudScore(app, { claimId: claim.id, score });

        assert.equal(res.status, 200);
        assert.equal(res.body.action, 'REJECTED');
        assert.equal(res.body.claim.status, 'REJECTED');
        assert.equal(res.body.claim.rejectionReason, 'FRAUD_SUSPECTED');

        const stored = await Claim.findById(claim.id);
        assert.equal(stored.status, 'REJECTED');
        assert.equal(stored.rejectionReason, 'FRAUD_SUSPECTED');
        assert.equal(stored.decision.actorType, 'SYSTEM');
        assert.equal(stored.decision.actorId, 'fraud-score-webhook');
        assert.equal(stored.decision.fraudScore, score);
        assert.ok(stored.decision.decidedAt >= before);
        assert.equal(await Payout.countDocuments(), 0);
      });
    }
  });

  describe('low scores', () => {
    for (const score of [0, 0.5, 0.79, 0.7999999]) {
      it(`leaves a PENDING claim untouched at score ${score}`, async () => {
        const claim = await createClaim();

        const res = await postFraudScore(app, { claimId: claim.id, score });

        assert.equal(res.status, 200);
        assert.equal(res.body.action, 'NONE');
        assert.equal(res.body.reason, 'BELOW_THRESHOLD');
        const stored = await Claim.findById(claim.id);
        assert.equal(stored.status, 'PENDING');
        assert.equal(stored.decision, undefined);
      });
    }
  });

  describe('claims that are no longer PENDING', () => {
    it('does not reject a claim an adjuster already approved, and keeps its payout', async () => {
      const claim = await createClaim();
      await postDecision(app, claim.id, { decision: 'APPROVED', adjusterId: 'adj-42' });

      const res = await postFraudScore(app, { claimId: claim.id, score: 0.99 });

      assert.equal(res.status, 200);
      assert.equal(res.body.action, 'NONE');
      assert.equal(res.body.reason, 'CLAIM_NOT_PENDING');
      const stored = await Claim.findById(claim.id);
      assert.equal(stored.status, 'APPROVED');
      assert.equal(stored.rejectionReason, undefined);
      assert.equal(stored.decision.actorId, 'adj-42');
      assert.equal(await Payout.countDocuments({ claimId: claim._id }), 1);
    });

    it('does not overwrite an adjuster rejection with FRAUD_SUSPECTED', async () => {
      const claim = await createClaim();
      await postDecision(app, claim.id, { decision: 'REJECTED', adjusterId: 'adj-42' });

      const res = await postFraudScore(app, { claimId: claim.id, score: 0.99 });

      assert.equal(res.body.action, 'NONE');
      const stored = await Claim.findById(claim.id);
      assert.equal(stored.rejectionReason, 'ADJUSTER_DECISION');
      assert.equal(stored.decision.actorId, 'adj-42');
    });

    it('is safe to redeliver: the second delivery changes nothing', async () => {
      const claim = await createClaim();
      await postFraudScore(app, { claimId: claim.id, score: 0.9 });
      const first = await Claim.findById(claim.id).lean();

      const res = await postFraudScore(app, { claimId: claim.id, score: 0.95 });

      assert.equal(res.status, 200);
      assert.equal(res.body.action, 'NONE');
      const second = await Claim.findById(claim.id).lean();
      assert.deepEqual(second.decision, first.decision);
    });

    it('blocks a later adjuster decision once fraud has rejected the claim', async () => {
      const claim = await createClaim();
      await postFraudScore(app, { claimId: claim.id, score: 0.85 });

      const res = await postDecision(app, claim.id, { decision: 'APPROVED', adjusterId: 'adj-42' });

      assert.equal(res.status, 409);
      assert.equal(await Payout.countDocuments(), 0);
    });
  });

  describe('unknown claims', () => {
    for (const score of [0.9, 0.1]) {
      it(`returns 404 at score ${score}`, async () => {
        const res = await postFraudScore(app, { claimId: newId(), score });

        assert.equal(res.status, 404);
        assert.equal(res.body.error.code, 'NOT_FOUND');
      });
    }
  });

  describe('invalid input', () => {
    const invalidBodies = {
      'missing claimId': { score: 0.9 },
      'malformed claimId': { claimId: 'abc', score: 0.9 },
      'numeric claimId': { claimId: 12345, score: 0.9 },
      'missing score': { claimId: 'VALID' },
      'null score': { claimId: 'VALID', score: null },
      'string score': { claimId: 'VALID', score: '0.9' },
      'score above 1': { claimId: 'VALID', score: 1.01 },
      'negative score': { claimId: 'VALID', score: -0.1 },
      'array body': [{ claimId: 'VALID', score: 0.9 }],
    };

    for (const [name, template] of Object.entries(invalidBodies)) {
      it(`returns 400 for ${name} and leaves the claim PENDING`, async () => {
        const claim = await createClaim();
        const body = JSON.parse(JSON.stringify(template).replaceAll('VALID', claim.id));

        const res = await postFraudScore(app, body);

        assert.equal(res.status, 400);
        assert.equal(res.body.error.code, 'INVALID_INPUT');
        assert.equal((await Claim.findById(claim.id)).status, 'PENDING');
      });
    }

    it('returns 400 for malformed JSON', async () => {
      const res = await postFraudScore(app, '{"claimId": ');

      assert.equal(res.status, 400);
    });
  });

  describe('signature verification', () => {
    it('returns 401 and changes nothing when the signature is missing', async () => {
      const claim = await createClaim();

      const res = await request(app).post('/webhooks/fraud-score').send({ claimId: claim.id, score: 0.99 });

      assert.equal(res.status, 401);
      assert.equal((await Claim.findById(claim.id)).status, 'PENDING');
    });

    it('returns 401 for a signature made with the wrong secret', async () => {
      const claim = await createClaim();

      const res = await postFraudScore(app, { claimId: claim.id, score: 0.99 }, { secret: 'wrong-secret' });

      assert.equal(res.status, 401);
      assert.equal((await Claim.findById(claim.id)).status, 'PENDING');
    });

    it('returns 401 when the body was changed after signing', async () => {
      const claim = await createClaim();
      const signedFor = JSON.stringify({ claimId: claim.id, score: 0.1 });
      const sent = JSON.stringify({ claimId: claim.id, score: 0.99 });

      const res = await request(app)
        .post('/webhooks/fraud-score')
        .set('Content-Type', 'application/json')
        .set(SIGNATURE_HEADER, sign(Buffer.from(signedFor), WEBHOOK_SECRET))
        .send(sent);

      assert.equal(res.status, 401);
      assert.equal((await Claim.findById(claim.id)).status, 'PENDING');
    });

    it('returns 401 for a garbage signature header', async () => {
      const claim = await createClaim();

      const res = await request(app)
        .post('/webhooks/fraud-score')
        .set(SIGNATURE_HEADER, 'sha256=nope')
        .send({ claimId: claim.id, score: 0.99 });

      assert.equal(res.status, 401);
    });
  });
});
