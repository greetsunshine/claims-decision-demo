'use strict';

const { describe, test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const h = require('./helpers');

const { Claim, Payout, Alert, WebhookDelivery } = h.models;

describe('POST /webhooks/fraud-score', () => {
  let replSet;
  let app;

  before(async () => {
    replSet = await h.startDb('fraud_test');
    app = h.makeApp();
  });
  after(() => h.stopDb(replSet));
  beforeEach(() => h.resetDb());

  async function approvedClaim(amountPaise = 75_000_00) {
    const claim = await h.createClaim({ amountPaise });
    const res = await h.decide(app, claim.id, 'APPROVED');
    assert.equal(res.status, 200);
    return claim;
  }

  describe('signature, freshness and replay', () => {
    test('an unsigned delivery gets 401 and changes nothing', async () => {
      const claim = await h.createClaim();
      const res = await h.sendFraudScore(app, { claimId: claim.id, score: 0.95 }, { omit: ['signature'] });
      assert.equal(res.status, 401);
      const stored = await Claim.findById(claim._id).lean();
      assert.equal(stored.status, 'PENDING');
      assert.equal(stored.fraudScores.length, 0);
    });

    test('missing timestamp or delivery id gets 401', async () => {
      const claim = await h.createClaim();
      for (const omit of [['timestamp'], ['deliveryId']]) {
        assert.equal((await h.sendFraudScore(app, { claimId: claim.id, score: 0.95 }, { omit })).status, 401);
      }
    });

    test('a signature from the wrong secret gets 401', async () => {
      const claim = await h.createClaim();
      const res = await h.sendFraudScore(app, { claimId: claim.id, score: 0.95 }, {
        secret: 'not-the-fraud-secret-0123456789abcdef0',
      });
      assert.equal(res.status, 401);
      assert.equal((await Claim.findById(claim._id).lean()).status, 'PENDING');
    });

    test('a body altered after signing gets 401', async () => {
      const claim = await h.createClaim();
      const deliveryId = 'dlv_tamper';
      const timestamp = String(h.nowSeconds());
      const { computeSignature } = require('../src/webhookSignature');
      const signature = computeSignature({
        secret: h.TEST_CONFIG.fraudWebhookSecret,
        timestamp,
        deliveryId,
        rawBody: Buffer.from(JSON.stringify({ claimId: claim.id, score: 0.1 })),
      });
      const res = await h.sendFraudScore(app, { claimId: claim.id, score: 0.99 }, { deliveryId, timestamp, signature });
      assert.equal(res.status, 401);
    });

    test('a delivery signed more than 5 minutes ago gets 401', async () => {
      const claim = await h.createClaim();
      const res = await h.sendFraudScore(app, { claimId: claim.id, score: 0.95 }, {
        timestamp: String(h.nowSeconds() - 301),
      });
      assert.equal(res.status, 401);
      assert.equal((await Claim.findById(claim._id).lean()).fraudScores.length, 0);
    });

    test('a delivery stamped more than 5 minutes in the future gets 401', async () => {
      const claim = await h.createClaim();
      const res = await h.sendFraudScore(app, { claimId: claim.id, score: 0.95 }, {
        timestamp: String(h.nowSeconds() + 301),
      });
      assert.equal(res.status, 401);
    });

    test('a delivery signed 4 minutes ago is accepted', async () => {
      const claim = await h.createClaim();
      const res = await h.sendFraudScore(app, { claimId: claim.id, score: 0.2 }, {
        timestamp: String(h.nowSeconds() - 240),
      });
      assert.equal(res.status, 200);
    });

    test('an already-seen delivery id gets 401 and is not applied twice', async () => {
      const claim = await h.createClaim();
      const opts = { deliveryId: 'dlv_once', timestamp: String(h.nowSeconds()) };
      const first = await h.sendFraudScore(app, { claimId: claim.id, score: 0.3 }, opts);
      const replay = await h.sendFraudScore(app, { claimId: claim.id, score: 0.3 }, opts);
      assert.equal(first.status, 200);
      assert.equal(replay.status, 401);
      assert.equal((await Claim.findById(claim._id).lean()).fraudScores.length, 1);
    });

    test('concurrent copies of one delivery: exactly one is applied', async () => {
      const claim = await h.createClaim();
      const opts = { deliveryId: 'dlv_burst', timestamp: String(h.nowSeconds()) };
      const responses = await Promise.all(
        Array.from({ length: 5 }, () => h.sendFraudScore(app, { claimId: claim.id, score: 0.4 }, opts)),
      );
      assert.deepEqual(responses.map((r) => r.status).sort(), [200, 401, 401, 401, 401]);
      assert.equal((await Claim.findById(claim._id).lean()).fraudScores.length, 1);
    });

    test('a delivery that fails mid-processing is not marked seen, so the sender can retry it', async () => {
      const claim = await h.createClaim();
      const opts = { deliveryId: 'dlv_retry', timestamp: String(h.nowSeconds()) };
      const original = Claim.updateOne;
      Claim.updateOne = () => { throw new Error('simulated database failure'); };
      let failed;
      try {
        failed = await h.quietly(() => h.sendFraudScore(app, { claimId: claim.id, score: 0.9 }, opts));
      } finally {
        Claim.updateOne = original;
      }
      assert.equal(failed.status, 500);
      assert.equal(await WebhookDelivery.countDocuments({ deliveryId: 'dlv_retry' }), 0);

      const retried = await h.sendFraudScore(app, { claimId: claim.id, score: 0.9 }, opts);
      assert.equal(retried.status, 200);
      assert.equal((await Claim.findById(claim._id).lean()).status, 'REJECTED');
    });
  });

  describe('every score is saved on the claim with its arrival time', () => {
    for (const status of ['PENDING', 'APPROVED', 'REJECTED', 'FLAGGED_FOR_REVIEW']) {
      test(`a low score on a ${status} claim is saved`, async () => {
        const claim = await h.createClaim({ status });
        const before = Date.now();
        const res = await h.sendFraudScore(app, { claimId: claim.id, score: 0.12 }, { deliveryId: 'dlv_low' });
        const after = Date.now();
        assert.equal(res.status, 200);
        assert.equal(res.body.action, 'SCORE_RECORDED');

        const stored = await Claim.findById(claim._id).lean();
        assert.equal(stored.status, status);
        assert.equal(stored.fraudScores.length, 1);
        const [entry] = stored.fraudScores;
        assert.equal(entry.score, 0.12);
        assert.equal(entry.deliveryId, 'dlv_low');
        assert.equal(entry.claimStatusAtReceipt, status);
        assert.ok(entry.receivedAt.getTime() >= before && entry.receivedAt.getTime() <= after);
      });
    }

    test('a high score on a REJECTED claim is saved and changes nothing else', async () => {
      const claim = await h.createClaim({ status: 'REJECTED' });
      const res = await h.sendFraudScore(app, { claimId: claim.id, score: 0.99 });
      assert.equal(res.status, 200);
      assert.equal(res.body.action, 'SCORE_RECORDED');
      const stored = await Claim.findById(claim._id).lean();
      assert.equal(stored.status, 'REJECTED');
      assert.equal(stored.fraudScores[0].score, 0.99);
      assert.equal(await Alert.countDocuments({}), 0);
    });

    test('successive scores accumulate in arrival order', async () => {
      const claim = await h.createClaim();
      for (const score of [0.1, 0.4, 0.6]) {
        assert.equal((await h.sendFraudScore(app, { claimId: claim.id, score })).status, 200);
      }
      const stored = await Claim.findById(claim._id).lean();
      assert.deepEqual(stored.fraudScores.map((s) => s.score), [0.1, 0.4, 0.6]);
    });
  });

  describe('high score on a PENDING claim', () => {
    test('0.8 or higher rejects the claim with reason FRAUD_SUSPECTED', async () => {
      const claim = await h.createClaim();
      const res = await h.sendFraudScore(app, { claimId: claim.id, score: 0.8 });
      assert.equal(res.status, 200);
      assert.equal(res.body.action, 'CLAIM_REJECTED');
      assert.equal(res.body.claimStatus, 'REJECTED');

      const stored = await Claim.findById(claim._id).lean();
      assert.equal(stored.status, 'REJECTED');
      assert.equal(stored.decision.outcome, 'REJECTED');
      assert.equal(stored.decision.reason, 'FRAUD_SUSPECTED');
      assert.deepEqual(stored.decision.decidedBy, { type: 'SYSTEM', system: 'fraud-score-webhook' });
      assert.ok(stored.decision.decidedAt instanceof Date);
      assert.equal(await Payout.countDocuments({}), 0);
    });

    test('just under 0.8 leaves the claim PENDING', async () => {
      const claim = await h.createClaim();
      const res = await h.sendFraudScore(app, { claimId: claim.id, score: 0.7999 });
      assert.equal(res.status, 200);
      assert.equal((await Claim.findById(claim._id).lean()).status, 'PENDING');
    });

    test('once rejected for fraud, an adjuster can no longer approve it', async () => {
      const claim = await h.createClaim();
      await h.sendFraudScore(app, { claimId: claim.id, score: 0.93 });
      const res = await h.decide(app, claim.id, 'APPROVED');
      assert.equal(res.status, 409);
      assert.equal(await Payout.countDocuments({}), 0);
    });
  });

  describe('late fraud signal after approval', () => {
    test('puts the payout ON_HOLD, flags the claim and records an alert', async () => {
      const claim = await approvedClaim();
      const res = await h.sendFraudScore(app, { claimId: claim.id, score: 0.91 }, { deliveryId: 'dlv_late' });

      assert.equal(res.status, 200);
      assert.equal(res.body.action, 'PAYOUT_HELD');
      assert.equal(res.body.claimStatus, 'FLAGGED_FOR_REVIEW');
      assert.equal(res.body.payout.status, 'ON_HOLD');

      const stored = await Claim.findById(claim._id).lean();
      assert.equal(stored.status, 'FLAGGED_FOR_REVIEW');
      assert.ok(stored.flaggedForReviewAt instanceof Date);
      assert.equal(stored.decision.outcome, 'APPROVED', 'the original decision is kept for the record');
      assert.equal(stored.fraudScores[0].claimStatusAtReceipt, 'APPROVED');

      const payout = await Payout.findOne({ claimId: claim._id }).lean();
      assert.equal(payout.status, 'ON_HOLD');
      assert.equal(payout.hold.reason, 'LATE_FRAUD_SIGNAL');

      const alerts = await Alert.find({ claimId: claim._id }).lean();
      assert.equal(alerts.length, 1);
      assert.equal(alerts[0].type, 'LATE_FRAUD_SIGNAL');
      assert.equal(alerts[0].status, 'OPEN');
      assert.equal(alerts[0].score, 0.91);
      assert.equal(alerts[0].deliveryId, 'dlv_late');
      assert.equal(String(alerts[0].payoutId), String(payout._id));
      assert.equal(String(payout.hold.alertId), String(alerts[0]._id));
    });

    test('a low score after approval is saved and the payout keeps going', async () => {
      const claim = await approvedClaim();
      const res = await h.sendFraudScore(app, { claimId: claim.id, score: 0.5 });
      assert.equal(res.body.action, 'SCORE_RECORDED');
      assert.equal((await Payout.findOne({ claimId: claim._id }).lean()).status, 'SCHEDULED');
      assert.equal((await Claim.findById(claim._id).lean()).status, 'APPROVED');
      assert.equal(await Alert.countDocuments({}), 0);
    });

    test('another high score on a flagged claim raises another alert; the payout stays held', async () => {
      const claim = await approvedClaim();
      await h.sendFraudScore(app, { claimId: claim.id, score: 0.85 });
      const res = await h.sendFraudScore(app, { claimId: claim.id, score: 0.97 });
      assert.equal(res.status, 200);
      assert.equal(res.body.action, 'ALERT_RAISED');
      assert.equal(await Alert.countDocuments({ claimId: claim._id }), 2);
      assert.equal((await Payout.findOne({ claimId: claim._id }).lean()).status, 'ON_HOLD');
      assert.equal((await Claim.findById(claim._id).lean()).fraudScores.length, 2);
    });

    test('an approved claim with no payout record still raises an alert', async () => {
      const claim = await h.createClaim({ status: 'APPROVED' });
      const res = await h.sendFraudScore(app, { claimId: claim.id, score: 0.88 });
      assert.equal(res.status, 200);
      const [alert] = await Alert.find({ claimId: claim._id }).lean();
      assert.ok(alert, 'never ignored silently');
      assert.match(alert.message, /no payout record/);
      assert.equal((await Claim.findById(claim._id).lean()).status, 'FLAGGED_FOR_REVIEW');
    });

    test('racing approval and high fraud score: the money is never left unguarded', async () => {
      for (let i = 0; i < 6; i += 1) {
        const claim = await h.createClaim();
        await Promise.all([
          h.decide(app, claim.id, 'APPROVED'),
          h.sendFraudScore(app, { claimId: claim.id, score: 0.95 }),
        ]);
        const stored = await Claim.findById(claim._id).lean();
        const payout = await Payout.findOne({ claimId: claim._id }).lean();
        if (stored.status === 'REJECTED') {
          assert.equal(payout, null, 'fraud won: no payout');
        } else {
          assert.equal(stored.status, 'FLAGGED_FOR_REVIEW', 'approval won: claim must be flagged');
          assert.equal(payout.status, 'ON_HOLD');
          assert.equal(await Alert.countDocuments({ claimId: claim._id }), 1);
        }
        assert.equal(stored.fraudScores.length, 1);
      }
    });
  });

  describe('unknown claims and invalid input', () => {
    test('an unknown claim returns 404', async () => {
      const res = await h.sendFraudScore(app, { claimId: new mongoose.Types.ObjectId().toString(), score: 0.9 });
      assert.equal(res.status, 404);
      assert.equal(res.body.error.code, 'CLAIM_NOT_FOUND');
    });

    const badPayloads = {
      'score above 1': { claimId: '64b7f0c2a1b2c3d4e5f60718', score: 1.5 },
      'negative score': { claimId: '64b7f0c2a1b2c3d4e5f60718', score: -0.1 },
      'score as a string': { claimId: '64b7f0c2a1b2c3d4e5f60718', score: '0.9' },
      'missing score': { claimId: '64b7f0c2a1b2c3d4e5f60718' },
      'missing claimId': { score: 0.9 },
      'malformed claimId': { claimId: 'claim-1', score: 0.9 },
    };
    for (const [label, payload] of Object.entries(badPayloads)) {
      test(`${label} returns 400`, async () => {
        const res = await h.sendFraudScore(app, payload);
        assert.equal(res.status, 400);
        assert.equal(res.body.error.code, 'INVALID_INPUT');
      });
    }

    test('signed but malformed JSON returns 400', async () => {
      const res = await h.sendFraudScore(app, null, { rawBody: '{"claimId": ' });
      assert.equal(res.status, 400);
    });
  });
});
