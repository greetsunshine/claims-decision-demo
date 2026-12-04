const request = require('supertest');
const mongoose = require('mongoose');
const { createApp } = require('../src/app');
const { Claim } = require('../src/models/Claim');
const { Payout } = require('../src/models/Payout');
const { sign, SIGNATURE_HEADER } = require('../src/webhookAuth');
const { FRAUD_SYSTEM_ACTOR } = require('../src/claimService');
const { startDb, stopDb, clearDb } = require('./setup');

jest.setTimeout(60000);

const SECRET = 'test-webhook-secret';
const app = createApp({ webhookSecret: SECRET });
const UNKNOWN_ID = new mongoose.Types.ObjectId().toHexString();

beforeAll(startDb);
afterAll(stopDb);
afterEach(async () => {
  jest.restoreAllMocks();
  await clearDb();
});

const makeClaim = (overrides = {}) => Claim.create({ amountCents: 125050, ...overrides });

const decide = (id, body) => request(app).post(`/claims/${id}/decision`).send(body);

function fraudScore(body, { signature } = {}) {
  const raw = JSON.stringify(body);
  return request(app)
    .post('/webhooks/fraud-score')
    .set('Content-Type', 'application/json')
    .set(SIGNATURE_HEADER, signature ?? sign(raw, SECRET))
    .send(raw);
}

describe('createApp', () => {
  it('refuses to start without a webhook secret', () => {
    expect(() => createApp({})).toThrow(/webhookSecret/);
  });
});

describe('POST /claims/:id/decision', () => {
  it('approves a PENDING claim and creates a payout for the claim amount', async () => {
    const claim = await makeClaim();
    const before = Date.now();

    const res = await decide(claim.id, { decision: 'APPROVED', adjusterId: 'adj-42' });

    expect(res.status).toBe(200);
    const stored = await Claim.findById(claim.id);
    expect(stored.status).toBe('APPROVED');
    expect(stored.decidedBy).toBe('adj-42');
    expect(stored.decidedAt.getTime()).toBeGreaterThanOrEqual(before);
    expect(stored.decidedAt.getTime()).toBeLessThanOrEqual(Date.now());
    expect(stored.rejectionReason).toBeNull();

    const payouts = await Payout.find({ claimId: claim._id });
    expect(payouts).toHaveLength(1);
    expect(payouts[0].amountCents).toBe(125050);
    expect(payouts[0].status).toBe('PENDING');
    expect(res.body.payout.amountCents).toBe(125050);
    expect(res.body.claim.status).toBe('APPROVED');
  });

  it('rejects a PENDING claim, records who and when, and creates no payout', async () => {
    const claim = await makeClaim();

    const res = await decide(claim.id, { decision: 'REJECTED', adjusterId: 'adj-7' });

    expect(res.status).toBe(200);
    expect(res.body.payout).toBeNull();
    const stored = await Claim.findById(claim.id);
    expect(stored.status).toBe('REJECTED');
    expect(stored.rejectionReason).toBe('ADJUSTER_DECISION');
    expect(stored.decidedBy).toBe('adj-7');
    expect(stored.decidedAt).toBeInstanceOf(Date);
    expect(await Payout.countDocuments()).toBe(0);
  });

  it.each(['APPROVED', 'REJECTED'])('returns 409 and changes nothing for a %s claim', async (status) => {
    const decidedAt = new Date('2026-01-01T00:00:00Z');
    const claim = await makeClaim({ status, decidedBy: 'first-adjuster', decidedAt });

    const res = await decide(claim.id, { decision: 'APPROVED', adjusterId: 'second-adjuster' });

    expect(res.status).toBe(409);
    const stored = await Claim.findById(claim.id);
    expect(stored.status).toBe(status);
    expect(stored.decidedBy).toBe('first-adjuster');
    expect(stored.decidedAt).toEqual(decidedAt);
    expect(await Payout.countDocuments()).toBe(0);
  });

  it('returns 404 for an unknown claim', async () => {
    const res = await decide(UNKNOWN_ID, { decision: 'APPROVED', adjusterId: 'adj-1' });
    expect(res.status).toBe(404);
    expect(await Payout.countDocuments()).toBe(0);
  });

  it('returns 400 for a malformed claim id', async () => {
    const res = await decide('not-an-id', { decision: 'APPROVED', adjusterId: 'adj-1' });
    expect(res.status).toBe(400);
  });

  it.each([
    ['invalid decision', { decision: 'MAYBE', adjusterId: 'adj-1' }],
    ['missing adjusterId', { decision: 'APPROVED' }],
    ['operator-injection adjusterId', { decision: 'APPROVED', adjusterId: { $gt: '' } }],
  ])('returns 400 for %s and leaves the claim PENDING', async (_label, body) => {
    const claim = await makeClaim();
    const res = await decide(claim.id, body);
    expect(res.status).toBe(400);
    expect((await Claim.findById(claim.id)).status).toBe('PENDING');
  });

  it('returns 400 for malformed JSON', async () => {
    const claim = await makeClaim();
    const res = await request(app)
      .post(`/claims/${claim.id}/decision`)
      .set('Content-Type', 'application/json')
      .send('{"decision": ');
    expect(res.status).toBe(400);
  });

  it('validates input before looking up the claim (400 wins over 404)', async () => {
    const res = await decide(UNKNOWN_ID, { decision: 'nope' });
    expect(res.status).toBe(400);
  });

  it('rolls back the approval if the payout cannot be created', async () => {
    const claim = await makeClaim();
    jest.spyOn(Payout, 'create').mockRejectedValueOnce(new Error('payout store down'));
    jest.spyOn(console, 'error').mockImplementation(() => {});

    const res = await decide(claim.id, { decision: 'APPROVED', adjusterId: 'adj-1' });

    expect(res.status).toBe(500);
    const stored = await Claim.findById(claim.id);
    expect(stored.status).toBe('PENDING');
    expect(stored.decidedBy).toBeNull();
    expect(stored.decidedAt).toBeNull();
    expect(await Payout.countDocuments()).toBe(0);
  });

  it('allows only one of several concurrent approvals and creates exactly one payout', async () => {
    const claim = await makeClaim();

    const results = await Promise.all(
      ['a', 'b', 'c', 'd', 'e'].map((adj) => decide(claim.id, { decision: 'APPROVED', adjusterId: adj })),
    );

    const statuses = results.map((r) => r.status).sort();
    expect(statuses.filter((s) => s === 200)).toHaveLength(1);
    expect(statuses.every((s) => s === 200 || s === 409)).toBe(true);
    expect(await Payout.countDocuments({ claimId: claim._id })).toBe(1);
  });

  it('enforces at most one payout per claim at the database level', async () => {
    const claim = await makeClaim();
    await Payout.create({ claimId: claim._id, amountCents: 1 });
    await expect(Payout.create({ claimId: claim._id, amountCents: 1 })).rejects.toThrow(/duplicate key/);
  });
});

describe('POST /webhooks/fraud-score', () => {
  it.each([0.8, 0.95, 1])('rejects a PENDING claim as FRAUD_SUSPECTED when score is %p', async (score) => {
    const claim = await makeClaim();

    const res = await fraudScore({ claimId: claim.id, score });

    expect(res.status).toBe(200);
    expect(res.body.action).toBe('REJECTED');
    const stored = await Claim.findById(claim.id);
    expect(stored.status).toBe('REJECTED');
    expect(stored.rejectionReason).toBe('FRAUD_SUSPECTED');
    expect(stored.fraudScore).toBe(score);
    expect(stored.decidedBy).toBe(FRAUD_SYSTEM_ACTOR);
    expect(stored.decidedAt).toBeInstanceOf(Date);
    expect(await Payout.countDocuments()).toBe(0);
  });

  it.each([0, 0.5, 0.7999])('leaves a PENDING claim alone when score is %p', async (score) => {
    const claim = await makeClaim();

    const res = await fraudScore({ claimId: claim.id, score });

    expect(res.status).toBe(200);
    expect(res.body.action).toBe('NONE');
    const stored = await Claim.findById(claim.id);
    expect(stored.status).toBe('PENDING');
    expect(stored.decidedBy).toBeNull();
  });

  it('does not overturn an already APPROVED claim (acknowledges with 200, no change)', async () => {
    const claim = await makeClaim();
    await decide(claim.id, { decision: 'APPROVED', adjusterId: 'adj-1' });

    const res = await fraudScore({ claimId: claim.id, score: 0.99 });

    expect(res.status).toBe(200);
    expect(res.body.action).toBe('NONE');
    const stored = await Claim.findById(claim.id);
    expect(stored.status).toBe('APPROVED');
    expect(stored.decidedBy).toBe('adj-1');
    expect(stored.rejectionReason).toBeNull();
    expect(await Payout.countDocuments({ claimId: claim._id })).toBe(1);
  });

  it('is idempotent when the same high score is delivered twice', async () => {
    const claim = await makeClaim();
    const first = await fraudScore({ claimId: claim.id, score: 0.9 });
    const decidedAt = (await Claim.findById(claim.id)).decidedAt;

    const second = await fraudScore({ claimId: claim.id, score: 0.9 });

    expect(first.body.action).toBe('REJECTED');
    expect(second.status).toBe(200);
    expect(second.body.action).toBe('NONE');
    expect((await Claim.findById(claim.id)).decidedAt).toEqual(decidedAt);
  });

  it('blocks a later adjuster approval once fraud has rejected the claim', async () => {
    const claim = await makeClaim();
    await fraudScore({ claimId: claim.id, score: 0.85 });

    const res = await decide(claim.id, { decision: 'APPROVED', adjusterId: 'adj-1' });

    expect(res.status).toBe(409);
    expect(await Payout.countDocuments()).toBe(0);
  });

  it('never ends up APPROVED-with-reason-FRAUD when racing an adjuster approval', async () => {
    for (let i = 0; i < 10; i += 1) {
      const claim = await makeClaim();
      const [approval, fraud] = await Promise.all([
        decide(claim.id, { decision: 'APPROVED', adjusterId: 'adj-1' }),
        fraudScore({ claimId: claim.id, score: 0.9 }),
      ]);
      const stored = await Claim.findById(claim.id);
      const payouts = await Payout.countDocuments({ claimId: claim._id });

      if (stored.status === 'APPROVED') {
        expect(approval.status).toBe(200);
        expect(fraud.body.action).toBe('NONE');
        expect(stored.rejectionReason).toBeNull();
        expect(payouts).toBe(1);
      } else {
        expect(stored.status).toBe('REJECTED');
        expect(stored.rejectionReason).toBe('FRAUD_SUSPECTED');
        expect(approval.status).toBe(409);
        expect(payouts).toBe(0);
      }
    }
  });

  it('returns 404 for an unknown claim (high score)', async () => {
    const res = await fraudScore({ claimId: UNKNOWN_ID, score: 0.9 });
    expect(res.status).toBe(404);
  });

  it('returns 404 for an unknown claim (low score)', async () => {
    const res = await fraudScore({ claimId: UNKNOWN_ID, score: 0.1 });
    expect(res.status).toBe(404);
  });

  it.each([
    ['missing score', (id) => ({ claimId: id })],
    ['string score', (id) => ({ claimId: id, score: '0.9' })],
    ['score above 1', (id) => ({ claimId: id, score: 9 })],
    ['negative score', (id) => ({ claimId: id, score: -1 })],
    ['malformed claimId', () => ({ claimId: 'abc', score: 0.9 })],
    ['missing claimId', () => ({ score: 0.9 })],
  ])('returns 400 for %s', async (_label, build) => {
    const claim = await makeClaim();
    const res = await fraudScore(build(claim.id));
    expect(res.status).toBe(400);
    expect((await Claim.findById(claim.id)).status).toBe('PENDING');
  });

  it('returns 401 and changes nothing when the signature is missing', async () => {
    const claim = await makeClaim();
    const res = await request(app).post('/webhooks/fraud-score').send({ claimId: claim.id, score: 0.99 });
    expect(res.status).toBe(401);
    expect((await Claim.findById(claim.id)).status).toBe('PENDING');
  });

  it('returns 401 when the signature was made with the wrong secret', async () => {
    const claim = await makeClaim();
    const body = { claimId: claim.id, score: 0.99 };
    const res = await fraudScore(body, { signature: sign(JSON.stringify(body), 'wrong-secret') });
    expect(res.status).toBe(401);
    expect((await Claim.findById(claim.id)).status).toBe('PENDING');
  });

  it('returns 401 when the body was altered after signing', async () => {
    const claim = await makeClaim();
    const signature = sign(JSON.stringify({ claimId: claim.id, score: 0.1 }), SECRET);
    const res = await fraudScore({ claimId: claim.id, score: 0.99 }, { signature });
    expect(res.status).toBe(401);
    expect((await Claim.findById(claim.id)).status).toBe('PENDING');
  });
});

describe('unknown routes', () => {
  it('returns 404', async () => {
    const res = await request(app).get('/nope');
    expect(res.status).toBe(404);
  });
});
