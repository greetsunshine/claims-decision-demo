'use strict';

const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { Claim } = require('../src/models/Claim');
const { Payout } = require('../src/models/Payout');
const {
  startDb,
  stopDb,
  resetDb,
  failNextCommits,
  clearFailpoints,
  buildApp,
  createClaim,
  postDecision,
  newId,
} = require('./helpers');

describe('POST /claims/:id/decision', () => {
  let app;

  before(async () => {
    await startDb();
    app = buildApp();
  });
  after(stopDb);
  beforeEach(async () => {
    await clearFailpoints();
    await resetDb();
  });

  describe('approving a PENDING claim', () => {
    it('marks the claim APPROVED and records who decided and when', async () => {
      const claim = await createClaim();
      const before = new Date();

      const res = await postDecision(app, claim.id, { decision: 'APPROVED', adjusterId: 'adj-42' });

      const after = new Date();
      assert.equal(res.status, 200);
      assert.equal(res.body.claim.status, 'APPROVED');
      assert.equal(res.body.claim.decision.actorType, 'ADJUSTER');
      assert.equal(res.body.claim.decision.actorId, 'adj-42');

      const stored = await Claim.findById(claim.id);
      assert.equal(stored.status, 'APPROVED');
      assert.equal(stored.decision.actorId, 'adj-42');
      assert.ok(stored.decision.decidedAt >= before && stored.decision.decidedAt <= after);
      assert.equal(stored.rejectionReason, undefined);
    });

    it('creates exactly one payout for the claim amount and currency', async () => {
      const claim = await createClaim({ amount: 987_654, currency: 'EUR' });

      const res = await postDecision(app, claim.id, { decision: 'APPROVED', adjusterId: 'adj-42' });

      assert.equal(res.status, 200);
      const payouts = await Payout.find({ claimId: claim._id });
      assert.equal(payouts.length, 1);
      assert.equal(payouts[0].amount, 987_654);
      assert.equal(payouts[0].currency, 'EUR');
      assert.equal(payouts[0].status, 'PENDING');
      assert.equal(payouts[0].approvedBy, 'adj-42');
      assert.deepEqual(res.body.payout, {
        id: payouts[0].id,
        claimId: claim.id,
        amount: 987_654,
        currency: 'EUR',
        status: 'PENDING',
        approvedBy: 'adj-42',
      });
    });

    it('trims whitespace around adjusterId before recording it', async () => {
      const claim = await createClaim();

      await postDecision(app, claim.id, { decision: 'APPROVED', adjusterId: '  adj-7  ' });

      const stored = await Claim.findById(claim.id);
      assert.equal(stored.decision.actorId, 'adj-7');
    });

    it('rolls back the approval if the payout cannot be created', async () => {
      const claim = await createClaim();
      // A stray payout for this claim makes the unique index reject the new one.
      await Payout.create({ claimId: claim._id, amount: 1, currency: 'USD', approvedBy: 'someone-else' });

      const res = await postDecision(app, claim.id, { decision: 'APPROVED', adjusterId: 'adj-42' });

      assert.equal(res.status, 500);
      const stored = await Claim.findById(claim.id);
      assert.equal(stored.status, 'PENDING', 'claim must not be APPROVED without its payout');
      assert.equal(stored.decision, undefined);
      assert.equal(await Payout.countDocuments({ claimId: claim._id }), 1);
    });

    it('creates exactly one payout when the transaction is retried after a transient commit failure', async () => {
      const claim = await createClaim();
      await failNextCommits(1);

      const res = await postDecision(app, claim.id, { decision: 'APPROVED', adjusterId: 'adj-42' });

      assert.equal(res.status, 200);
      assert.equal((await Claim.findById(claim.id)).status, 'APPROVED');
      assert.equal(await Payout.countDocuments({ claimId: claim._id }), 1);
    });
  });

  describe('rejecting a PENDING claim', () => {
    it('marks the claim REJECTED, records the decision and creates no payout', async () => {
      const claim = await createClaim();

      const res = await postDecision(app, claim.id, { decision: 'REJECTED', adjusterId: 'adj-9' });

      assert.equal(res.status, 200);
      assert.equal(res.body.claim.status, 'REJECTED');
      assert.equal(res.body.claim.rejectionReason, 'ADJUSTER_DECISION');
      assert.equal(res.body.payout, null);

      const stored = await Claim.findById(claim.id);
      assert.equal(stored.status, 'REJECTED');
      assert.equal(stored.decision.actorId, 'adj-9');
      assert.ok(stored.decision.decidedAt instanceof Date);
      assert.equal(await Payout.countDocuments(), 0);
    });
  });

  describe('claims that are not PENDING', () => {
    for (const status of ['APPROVED', 'REJECTED']) {
      it(`returns 409 for a ${status} claim and changes nothing`, async () => {
        const claim = await createClaim({ status });

        const res = await postDecision(app, claim.id, { decision: 'APPROVED', adjusterId: 'adj-42' });

        assert.equal(res.status, 409);
        assert.equal(res.body.error.code, 'CONFLICT');
        assert.equal(res.body.error.details.currentStatus, status);
        const stored = await Claim.findById(claim.id);
        assert.equal(stored.status, status);
        assert.equal(stored.decision, undefined);
        assert.equal(await Payout.countDocuments(), 0);
      });
    }

    it('keeps the original decision when a claim is decided twice', async () => {
      const claim = await createClaim();
      await postDecision(app, claim.id, { decision: 'APPROVED', adjusterId: 'first' });

      const res = await postDecision(app, claim.id, { decision: 'REJECTED', adjusterId: 'second' });

      assert.equal(res.status, 409);
      const stored = await Claim.findById(claim.id);
      assert.equal(stored.status, 'APPROVED');
      assert.equal(stored.decision.actorId, 'first');
      assert.equal(await Payout.countDocuments({ claimId: claim._id }), 1);
    });

    it('does not create a second payout when an approved claim is approved again', async () => {
      const claim = await createClaim();
      await postDecision(app, claim.id, { decision: 'APPROVED', adjusterId: 'adj-1' });

      const res = await postDecision(app, claim.id, { decision: 'APPROVED', adjusterId: 'adj-1' });

      assert.equal(res.status, 409);
      assert.equal(await Payout.countDocuments({ claimId: claim._id }), 1);
    });
  });

  describe('unknown claims', () => {
    it('returns 404 for a well-formed id that does not exist', async () => {
      const res = await postDecision(app, newId(), { decision: 'APPROVED', adjusterId: 'adj-42' });

      assert.equal(res.status, 404);
      assert.equal(res.body.error.code, 'NOT_FOUND');
      assert.equal(await Payout.countDocuments(), 0);
    });
  });

  describe('invalid input', () => {
    it('returns 400 for a malformed claim id', async () => {
      for (const id of ['not-an-id', '123', 'aaaaaaaaaaaa' /* 12 chars, which mongoose would accept */]) {
        const res = await postDecision(app, id, { decision: 'APPROVED', adjusterId: 'adj-42' });
        assert.equal(res.status, 400, `id ${id}`);
        assert.equal(res.body.error.code, 'INVALID_INPUT');
      }
    });

    const invalidBodies = {
      'missing decision': { adjusterId: 'adj-42' },
      'lowercase decision': { decision: 'approved', adjusterId: 'adj-42' },
      'PENDING as a decision': { decision: 'PENDING', adjusterId: 'adj-42' },
      'unknown decision': { decision: 'MAYBE', adjusterId: 'adj-42' },
      'non-string decision': { decision: true, adjusterId: 'adj-42' },
      'missing adjusterId': { decision: 'APPROVED' },
      'empty adjusterId': { decision: 'APPROVED', adjusterId: '' },
      'whitespace adjusterId': { decision: 'APPROVED', adjusterId: '   ' },
      'numeric adjusterId': { decision: 'APPROVED', adjusterId: 42 },
      'object adjusterId': { decision: 'APPROVED', adjusterId: { $ne: null } },
      'overlong adjusterId': { decision: 'APPROVED', adjusterId: 'a'.repeat(129) },
      'array body': [{ decision: 'APPROVED', adjusterId: 'adj-42' }],
    };

    for (const [name, body] of Object.entries(invalidBodies)) {
      it(`returns 400 for ${name} and leaves the claim PENDING`, async () => {
        const claim = await createClaim();

        const res = await postDecision(app, claim.id, body);

        assert.equal(res.status, 400);
        assert.equal(res.body.error.code, 'INVALID_INPUT');
        assert.equal((await Claim.findById(claim.id)).status, 'PENDING');
        assert.equal(await Payout.countDocuments(), 0);
      });
    }

    it('reports every invalid field at once', async () => {
      const claim = await createClaim();

      const res = await postDecision(app, claim.id, { decision: 'nope' });

      assert.equal(res.status, 400);
      assert.deepEqual(res.body.error.details.map((d) => d.field).sort(), ['adjusterId', 'decision']);
    });

    it('returns 400 for malformed JSON', async () => {
      const claim = await createClaim();

      const res = await request(app)
        .post(`/claims/${claim.id}/decision`)
        .set('Content-Type', 'application/json')
        .send('{"decision": "APPROVED",');

      assert.equal(res.status, 400);
      assert.equal(res.body.error.code, 'INVALID_INPUT');
    });

    it('returns 400 when there is no JSON body', async () => {
      const claim = await createClaim();

      const res = await request(app).post(`/claims/${claim.id}/decision`);

      assert.equal(res.status, 400);
    });

    it('returns 400 (not 404) for an invalid body on an unknown claim', async () => {
      const res = await postDecision(app, newId(), { decision: 'nope', adjusterId: 'adj-42' });

      assert.equal(res.status, 400);
    });
  });
});
