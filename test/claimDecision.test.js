'use strict';

const { describe, it, before, after, beforeEach, mock } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { createApp } = require('../src/app');
const { Claim } = require('../src/models/claim');
const { Payout } = require('../src/models/payout');
const { startDb, clearDb, stopDb, createClaim } = require('./helpers/db');

const app = createApp();
const UNKNOWN_ID = '65a1b2c3d4e5f60718293a4b';

function decide(claimId, body) {
  return request(app).post(`/claims/${claimId}/decision`).send(body);
}

describe('POST /claims/:id/decision', () => {
  before(startDb);
  after(stopDb);
  beforeEach(clearDb);

  describe('approving a PENDING claim', () => {
    it('marks it APPROVED, records who and when, and creates a payout for the claim amount', async () => {
      const claim = await createClaim({ amount: 1250.5 });
      const startedAt = Date.now();

      const res = await decide(claim.id, { decision: 'APPROVED', adjusterId: 'adj-42' });

      assert.equal(res.status, 200);
      assert.equal(res.body.claim.status, 'APPROVED');
      assert.equal(res.body.payout.amount, 1250.5);
      assert.equal(res.body.payout.claimId, claim.id);

      const stored = await Claim.findById(claim.id).lean();
      assert.equal(stored.status, 'APPROVED');
      assert.equal(stored.decidedBy, 'adj-42');
      assert.ok(stored.decidedAt instanceof Date);
      assert.ok(stored.decidedAt.getTime() >= startedAt && stored.decidedAt.getTime() <= Date.now());
      assert.equal(stored.rejectionReason, null);

      const payouts = await Payout.find({ claimId: claim._id }).lean();
      assert.equal(payouts.length, 1);
      assert.equal(payouts[0].amount, 1250.5);
      assert.equal(payouts[0].status, 'PENDING');
      assert.equal(payouts[0].createdBy, 'adj-42');
    });

    it('leaves the claim PENDING and writes no payout if the payout cannot be created', async () => {
      const claim = await createClaim();
      const createPayout = mock.method(Payout, 'create', async () => {
        throw new Error('simulated payout store failure');
      });
      const logError = mock.method(console, 'error', () => {});
      try {
        const res = await decide(claim.id, { decision: 'APPROVED', adjusterId: 'adj-42' });
        assert.equal(res.status, 500);
      } finally {
        createPayout.mock.restore();
        logError.mock.restore();
      }

      const stored = await Claim.findById(claim.id).lean();
      assert.equal(stored.status, 'PENDING');
      assert.equal(stored.decidedBy, null);
      assert.equal(stored.decidedAt, null);
      assert.equal(await Payout.countDocuments(), 0);
    });
  });

  describe('rejecting a PENDING claim', () => {
    it('marks it REJECTED, records who and when, and creates no payout', async () => {
      const claim = await createClaim();

      const res = await decide(claim.id, { decision: 'REJECTED', adjusterId: 'adj-7' });

      assert.equal(res.status, 200);
      assert.equal(res.body.claim.status, 'REJECTED');
      assert.equal(res.body.payout, null);

      const stored = await Claim.findById(claim.id).lean();
      assert.equal(stored.status, 'REJECTED');
      assert.equal(stored.decidedBy, 'adj-7');
      assert.ok(stored.decidedAt instanceof Date);
      assert.equal(stored.rejectionReason, null);
      assert.equal(await Payout.countDocuments(), 0);
    });
  });

  describe('claims that are not PENDING', () => {
    for (const status of ['APPROVED', 'REJECTED']) {
      for (const decision of ['APPROVED', 'REJECTED']) {
        it(`returns 409 for ${decision} on an ${status} claim and changes nothing`, async () => {
          const decidedAt = new Date('2026-01-01T00:00:00Z');
          const claim = await createClaim({ status, decidedBy: 'adj-original', decidedAt });

          const res = await decide(claim.id, { decision, adjusterId: 'adj-late' });

          assert.equal(res.status, 409);
          assert.equal(res.body.error.code, 'CONFLICT');
          const stored = await Claim.findById(claim.id).lean();
          assert.equal(stored.status, status);
          assert.equal(stored.decidedBy, 'adj-original');
          assert.equal(stored.decidedAt.getTime(), decidedAt.getTime());
          assert.equal(await Payout.countDocuments(), 0);
        });
      }
    }

    it('does not create a second payout when an approved claim is approved again', async () => {
      const claim = await createClaim();
      assert.equal((await decide(claim.id, { decision: 'APPROVED', adjusterId: 'adj-1' })).status, 200);

      const res = await decide(claim.id, { decision: 'APPROVED', adjusterId: 'adj-2' });

      assert.equal(res.status, 409);
      assert.equal(await Payout.countDocuments({ claimId: claim._id }), 1);
      assert.equal((await Claim.findById(claim.id).lean()).decidedBy, 'adj-1');
    });
  });

  describe('concurrent decisions', () => {
    it('lets exactly one of several simultaneous approvals win, with exactly one payout', async () => {
      const claim = await createClaim({ amount: 500 });

      const responses = await Promise.all(
        Array.from({ length: 8 }, (_, i) => decide(claim.id, { decision: 'APPROVED', adjusterId: `adj-${i}` })),
      );

      const statuses = responses.map((r) => r.status).sort();
      assert.deepEqual(statuses, [200, 409, 409, 409, 409, 409, 409, 409]);
      const winner = responses.find((r) => r.status === 200);
      const stored = await Claim.findById(claim.id).lean();
      assert.equal(stored.decidedBy, winner.body.claim.decidedBy);
      assert.equal(await Payout.countDocuments({ claimId: claim._id }), 1);
    });

    it('keeps the payout consistent with the winner when an approval and a rejection race', async () => {
      for (let round = 0; round < 10; round += 1) {
        await clearDb();
        const claim = await createClaim();

        const [approve, reject] = await Promise.all([
          decide(claim.id, { decision: 'APPROVED', adjusterId: 'adj-a' }),
          decide(claim.id, { decision: 'REJECTED', adjusterId: 'adj-r' }),
        ]);

        assert.deepEqual([approve.status, reject.status].sort(), [200, 409]);
        const stored = await Claim.findById(claim.id).lean();
        const payouts = await Payout.countDocuments({ claimId: claim._id });
        if (stored.status === 'APPROVED') {
          assert.equal(approve.status, 200);
          assert.equal(payouts, 1);
        } else {
          assert.equal(stored.status, 'REJECTED');
          assert.equal(reject.status, 200);
          assert.equal(payouts, 0);
        }
      }
    });
  });

  describe('unknown claims', () => {
    it('returns 404 for a well-formed id that does not exist', async () => {
      const res = await decide(UNKNOWN_ID, { decision: 'APPROVED', adjusterId: 'adj-1' });
      assert.equal(res.status, 404);
      assert.equal(res.body.error.code, 'NOT_FOUND');
      assert.equal(await Payout.countDocuments(), 0);
    });
  });

  describe('invalid input', () => {
    it('returns 400 for a malformed claim id', async () => {
      const res = await decide('not-an-id', { decision: 'APPROVED', adjusterId: 'adj-1' });
      assert.equal(res.status, 400);
      assert.equal(res.body.error.code, 'INVALID_INPUT');
    });

    const invalidBodies = {
      'no body': undefined,
      'missing decision': { adjusterId: 'adj-1' },
      'unknown decision': { decision: 'ESCALATED', adjusterId: 'adj-1' },
      'missing adjusterId': { decision: 'APPROVED' },
      'blank adjusterId': { decision: 'APPROVED', adjusterId: '  ' },
      'non-string adjusterId': { decision: 'APPROVED', adjusterId: 12 },
      'array body': [{ decision: 'APPROVED', adjusterId: 'adj-1' }],
    };
    for (const [name, body] of Object.entries(invalidBodies)) {
      it(`returns 400 for ${name} and leaves the claim PENDING`, async () => {
        const claim = await createClaim();
        const res = await decide(claim.id, body);
        assert.equal(res.status, 400);
        assert.equal(res.body.error.code, 'INVALID_INPUT');
        assert.equal((await Claim.findById(claim.id).lean()).status, 'PENDING');
        assert.equal(await Payout.countDocuments(), 0);
      });
    }

    it('returns 400 for malformed JSON', async () => {
      const claim = await createClaim();
      const res = await request(app)
        .post(`/claims/${claim.id}/decision`)
        .set('Content-Type', 'application/json')
        .send('{"decision": "APPROVED",');
      assert.equal(res.status, 400);
      assert.equal(res.body.error.code, 'INVALID_INPUT');
    });

    it('validates input before looking up the claim', async () => {
      const res = await decide(UNKNOWN_ID, { decision: 'nope', adjusterId: 'adj-1' });
      assert.equal(res.status, 400);
    });
  });
});
