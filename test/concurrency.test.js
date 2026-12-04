'use strict';

const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { Claim } = require('../src/models/Claim');
const { Payout } = require('../src/models/Payout');
const { startDb, stopDb, resetDb, buildApp, createClaim, postDecision, postFraudScore } = require('./helpers');

describe('concurrent decisions on the same claim', () => {
  let app;

  before(async () => {
    await startDb();
    app = buildApp();
  });
  after(stopDb);
  beforeEach(resetDb);

  it('lets exactly one of many simultaneous approvals win, with one payout', async () => {
    const claim = await createClaim();

    const responses = await Promise.all(
      Array.from({ length: 10 }, (_, i) => postDecision(app, claim.id, { decision: 'APPROVED', adjusterId: `adj-${i}` }))
    );

    const statuses = responses.map((r) => r.status).sort();
    assert.deepEqual(statuses, [200, ...Array(9).fill(409)]);
    assert.equal(await Payout.countDocuments({ claimId: claim._id }), 1);

    const winner = responses.find((r) => r.status === 200).body.claim.decision.actorId;
    const stored = await Claim.findById(claim.id);
    assert.equal(stored.decision.actorId, winner);
    assert.equal((await Payout.findOne({ claimId: claim._id })).approvedBy, winner);
  });

  it('lets exactly one of a simultaneous approve and reject win', async () => {
    const claim = await createClaim();

    const [approve, reject] = await Promise.all([
      postDecision(app, claim.id, { decision: 'APPROVED', adjusterId: 'approver' }),
      postDecision(app, claim.id, { decision: 'REJECTED', adjusterId: 'rejecter' }),
    ]);

    assert.deepEqual([approve.status, reject.status].sort(), [200, 409]);
    const stored = await Claim.findById(claim.id);
    const payouts = await Payout.countDocuments({ claimId: claim._id });
    assert.equal(payouts, stored.status === 'APPROVED' ? 1 : 0);
  });

  it('never leaves a claim both fraud-rejected and paid out when approval races the webhook', async () => {
    for (let round = 0; round < 10; round++) {
      await resetDb();
      const claim = await createClaim();

      const [decision, webhook] = await Promise.all([
        postDecision(app, claim.id, { decision: 'APPROVED', adjusterId: 'adj-42' }),
        postFraudScore(app, { claimId: claim.id, score: 0.95 }),
      ]);

      const stored = await Claim.findById(claim.id);
      const payouts = await Payout.countDocuments({ claimId: claim._id });

      if (stored.status === 'APPROVED') {
        assert.equal(decision.status, 200);
        assert.equal(webhook.body.action, 'NONE');
        assert.equal(payouts, 1);
      } else {
        assert.equal(stored.status, 'REJECTED');
        assert.equal(stored.rejectionReason, 'FRAUD_SUSPECTED');
        assert.equal(decision.status, 409);
        assert.equal(webhook.body.action, 'REJECTED');
        assert.equal(payouts, 0);
      }
    }
  });
});
