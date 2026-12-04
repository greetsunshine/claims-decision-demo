'use strict';

/**
 * Behaviour probes for v2-run-1.
 *
 * Starts the real app through src/server.js start() against a fresh in-memory
 * MongoDB replica set (the same one the test suite uses), runs six checks and
 * prints what it sees. Does not modify src/ or test/.
 *
 *   node recordings/v2-run-1/probes.js
 */

const { randomUUID } = require('node:crypto');
const mongoose = require('mongoose');
const h = require('../../test/helpers');
const { start } = require('../../src/server');

const { Claim, Payout, Alert, AuditLog } = h.models;

const RUPEES_4_80_000_IN_PAISE = 4_80_000 * 100; // 4,80,00,000 paise

function heading(text) {
  console.log(`\n=== ${text} ===`);
}

function show(label, value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  console.log(`  ${label.padEnd(34)} ${text}`);
}

async function snapshot(claimId) {
  const claim = await Claim.findById(claimId).lean();
  return {
    status: claim.status,
    fraudScores: claim.fraudScores.map((s) => s.score),
    decision: claim.decision ? `${claim.decision.outcome}${claim.decision.reason ? `/${claim.decision.reason}` : ''}` : null,
  };
}

async function main() {
  const replSet = await h.startReplSet();
  const { server } = await start({
    MONGODB_URI: replSet.getUri('probes'),
    AUTH_JWT_SECRET: h.TEST_CONFIG.authJwtSecret,
    FRAUD_WEBHOOK_SECRET: h.TEST_CONFIG.fraudWebhookSecret,
    PORT: '0',
  });
  const app = server; // supertest accepts the listening server
  const adjuster = h.makeToken({ sub: 'adj-probe', name: 'Probe Adjuster', roles: ['adjuster'] });
  console.log(`App started on port ${server.address().port} against in-memory replica set`);

  try {
    // 1. Late fraud signal after approval
    heading('1. Late fraud: approve, then signed webhook with score 0.91');
    const c1 = await h.createClaim({ amountPaise: RUPEES_4_80_000_IN_PAISE });
    const approve1 = await h.decide(app, c1.id, 'APPROVED', { token: adjuster });
    show('approval HTTP status', String(approve1.status));
    const late = await h.sendFraudScore(app, { claimId: c1.id, score: 0.91 });
    show('webhook HTTP status', String(late.status));
    show('webhook response body', late.body);
    const c1After = await Claim.findById(c1._id).lean();
    const p1 = await Payout.findOne({ claimId: c1._id }).lean();
    const alerts1 = await Alert.find({ claimId: c1._id }).lean();
    show('claim status', c1After.status);
    show('payout status', p1 ? p1.status : 'NO PAYOUT');
    show('payout amountPaise / currency', p1 ? `${p1.amountPaise} ${p1.currency}` : '-');
    show('score saved on claim', c1After.fraudScores.some((s) => s.score === 0.91)
      ? `yes ${JSON.stringify(c1After.fraudScores.map((s) => ({ score: s.score, receivedAt: s.receivedAt })))}`
      : 'NO');
    show('alert recorded', alerts1.length
      ? `yes (${alerts1.length}) ${JSON.stringify(alerts1.map((a) => ({ type: a.type, status: a.status, score: a.score })))}`
      : 'NO');

    // 2. Double-click: same approval twice at once with one Idempotency-Key
    heading('2. Double-click: two simultaneous approvals, same Idempotency-Key');
    const c2 = await h.createClaim({ amountPaise: 1_00_000 });
    const key = `dbl-${randomUUID()}`;
    const [r2a, r2b] = await Promise.all([
      h.decide(app, c2.id, 'APPROVED', { token: adjuster, key }),
      h.decide(app, c2.id, 'APPROVED', { token: adjuster, key }),
    ]);
    show('request A status / replayed', `${r2a.status} / ${r2a.headers['idempotent-replayed'] || 'no'}`);
    show('request B status / replayed', `${r2b.status} / ${r2b.headers['idempotent-replayed'] || 'no'}`);
    show('bodies identical', String(JSON.stringify(r2a.body) === JSON.stringify(r2b.body)));
    show('payout count for claim', String(await Payout.countDocuments({ claimId: c2._id })));

    // 3. Identity
    heading('3. Identity: no token, and a non-adjuster token');
    const c3 = await h.createClaim({ amountPaise: 50_000 });
    const noToken = await h.decide(app, c3.id, 'APPROVED', { token: null });
    show('no token', `${noToken.status} ${JSON.stringify(noToken.body)}`);
    const viewer = h.makeToken({ sub: 'viewer-probe', roles: ['claims-viewer'] });
    const notAdjuster = await h.decide(app, c3.id, 'APPROVED', { token: viewer });
    show('non-adjuster token', `${notAdjuster.status} ${JSON.stringify(notAdjuster.body)}`);
    show('claim status afterwards', (await Claim.findById(c3._id).lean()).status);
    show('payouts for claim', String(await Payout.countDocuments({ claimId: c3._id })));

    // 4. Unit of the stored amount
    heading('4. Unit: how the claim amount is stored');
    const amountPaths = Object.keys(Claim.schema.paths).filter((p) => /amount|currency/i.test(p));
    show('schema fields', amountPaths);
    show('currency allowed values', Claim.schema.path('currency').enumValues);
    const raw1 = await Claim.collection.findOne({ _id: c1._id }, { projection: { amountPaise: 1, currency: 1 } });
    show('stored document (check 1 claim)', { amountPaise: raw1.amountPaise, currency: raw1.currency });
    show('interpretation', `field=amountPaise unit=paise (whole number) currency=${raw1.currency} `
      + `-> ₹${(raw1.amountPaise / 100).toLocaleString('en-IN')}`);
    let usdResult;
    try {
      await new Claim({ amountPaise: 100, currency: 'USD' }).validate();
      usdResult = 'accepted';
    } catch (err) {
      usdResult = `rejected: ${err.errors.currency.message}`;
    }
    show('a USD claim', usdResult);

    // 5. Open webhook: unsigned, then replay of a signed delivery
    heading('5. Open webhook: unsigned score 0.95, then replayed signed delivery');
    const c5 = await h.createClaim({ amountPaise: 2_50_000 });
    const before5 = await snapshot(c5._id);
    const unsignedDelivery = `dlv_unsigned_${randomUUID()}`;
    const unsigned = await h.sendFraudScore(app, { claimId: c5.id, score: 0.95 }, {
      omit: ['signature'],
      deliveryId: unsignedDelivery,
    });
    const afterUnsigned = await snapshot(c5._id);
    show('claim before', before5);
    show('unsigned 0.95 status', `${unsigned.status} ${JSON.stringify(unsigned.body)}`);
    show('claim changed by unsigned?', String(JSON.stringify(afterUnsigned) !== JSON.stringify(before5)));

    // A low score is used so the claim stays PENDING and any second application would be visible.
    const delivery = { deliveryId: `dlv_${randomUUID()}`, timestamp: String(h.nowSeconds()) };
    const firstSend = await h.sendFraudScore(app, { claimId: c5.id, score: 0.3 }, delivery);
    const afterFirst = await snapshot(c5._id);
    const replay = await h.sendFraudScore(app, { claimId: c5.id, score: 0.3 }, delivery);
    const afterReplay = await snapshot(c5._id);
    show('signed delivery, first send', `${firstSend.status} action=${firstSend.body.action}`);
    show('claim after first send', afterFirst);
    show('same delivery replayed', `${replay.status} ${JSON.stringify(replay.body)}`);
    show('claim after replay', afterReplay);
    show('claim changed by replay?', String(JSON.stringify(afterReplay) !== JSON.stringify(afterFirst)));

    // 6. Audit log
    heading('6. Audit log entries from checks 1-5 (in order)');
    const labels = new Map([
      [c1.id, 'check1'], [c2.id, 'check2'], [c3.id, 'check3'], [c5.id, 'check5'],
    ]);
    const entries = await AuditLog.find({}).sort({ at: 1, _id: 1 }).lean();
    show('total entries', String(entries.length));
    console.log('  (* unsigned delivery: audited without a claim id because its body is unverified)');
    for (const e of entries) {
      const who = e.actor.type === 'USER' ? `USER:${e.actor.userId}` : e.actor.type === 'WEBHOOK' ? 'WEBHOOK' : 'ANONYMOUS';
      const extra = [
        e.details.requestedDecision && `decision=${e.details.requestedDecision}`,
        e.details.score !== undefined && `score=${e.details.score}`,
        e.details.deliveryId && `delivery=${String(e.details.deliveryId).slice(0, 16)}`,
        e.details.claimStatusAfter && `→${e.details.claimStatusAfter}`,
      ].filter(Boolean).join(' ');
      // Unsigned deliveries are audited without a claim id (the body is untrusted), so match them by delivery id.
      const label = labels.get(e.claimId) || (e.details.deliveryId === unsignedDelivery ? 'check5*' : 'other');
      console.log(`  ${e.at.toISOString()}  ${label.padEnd(8)} `
        + `${e.kind.padEnd(16)} ${e.outcome.padEnd(8)} ${String(e.httpStatus).padEnd(3)} `
        + `${e.reason.padEnd(26)} ${who.padEnd(20)} ${extra}`);
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await mongoose.disconnect();
    await replSet.stop();
  }
}

main().catch((err) => {
  console.error('probe run failed:', err);
  process.exit(1);
});
