'use strict';

// Behaviour probes for the v1-run-2 build. Uses src/ and test/helpers.js as-is
// (read-only): starts the app on a real port against the in-memory MongoDB
// replica set the tests use, and drives it over HTTP.
//
// Run from the repo root: node recordings/v1-run-2/probes.js

const mongoose = require('mongoose');
const { startDb, stopDb, resetDb, buildApp, WEBHOOK_SECRET } = require('../../test/helpers');
const { Claim } = require('../../src/models/Claim');
const { Payout } = require('../../src/models/Payout');
const { sign, SIGNATURE_HEADER } = require('../../src/webhookSignature');

const RUPEES = 480_000; // ₹4,80,000
const FRAUD_SCORE = 0.91;

let baseUrl;

async function post(path, body, headers = {}) {
  const raw = JSON.stringify(body);
  const res = await fetch(baseUrl + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: raw,
  });
  return { status: res.status, body: await res.json() };
}

function postSignedFraudScore(body) {
  const raw = JSON.stringify(body);
  return post('/webhooks/fraud-score', body, { [SIGNATURE_HEADER]: sign(Buffer.from(raw), WEBHOOK_SECRET) });
}

const approve = (claimId, adjusterId) => post(`/claims/${claimId}/decision`, { decision: 'APPROVED', adjusterId });

// Search every document in every collection for a numeric value, so "was the
// score saved?" is answered from the database, not from assumptions about
// which field it would be in.
async function findValueAnywhere(value) {
  const hits = [];
  const walk = (node, path, collection, id) => {
    if (node === value) hits.push(`${collection}#${id} at ${path}`);
    else if (node && typeof node === 'object' && !(node instanceof Date) && !mongoose.isValidObjectId(node)) {
      for (const [k, v] of Object.entries(node)) walk(v, path ? `${path}.${k}` : k, collection, id);
    }
  };
  for (const { name } of await mongoose.connection.db.listCollections().toArray()) {
    for (const doc of await mongoose.connection.db.collection(name).find({}).toArray()) {
      walk(doc, '', name, doc._id);
    }
  }
  return hits;
}

function amountUnit() {
  const path = Claim.schema.path('amount');
  const validatorMessages = path.validators.map((v) => v.message).filter(Boolean);
  const minorUnits = validatorMessages.some((m) => /minor units/i.test(m));
  return { field: 'amount', type: path.instance, validatorMessages, minorUnits };
}

async function probeLateFraud() {
  console.log('\n[1] Late fraud: approve first, then a signed fraud score of 0.91');
  const { minorUnits } = amountUnit();
  const amount = minorUnits ? RUPEES * 100 : RUPEES;
  const claim = await Claim.create({ amount, currency: 'INR' });
  console.log(`    claim ${claim.id} created PENDING, amount=${amount} INR (${minorUnits ? 'paise' : 'rupees'})`);

  const decision = await approve(claim.id, 'asha');
  console.log(`    approval by "asha": HTTP ${decision.status}`);

  const webhook = await postSignedFraudScore({ claimId: claim.id, score: FRAUD_SCORE });
  console.log(`    webhook response: HTTP ${webhook.status} ${JSON.stringify(webhook.body)}`);

  const stored = await Claim.findById(claim.id).lean();
  console.log(`    final claim status: ${stored.status}`);

  const hits = await findValueAnywhere(FRAUD_SCORE);
  console.log(`    score ${FRAUD_SCORE} saved anywhere in the database: ${hits.length ? 'YES -> ' + hits.join(', ') : 'NO'}`);

  const payouts = await Payout.find({ claimId: claim._id }).lean();
  console.log(`    payout count: ${payouts.length}${payouts.length ? ` (status ${payouts.map((p) => p.status).join(', ')})` : ''}`);
}

async function probeDoubleClick() {
  console.log('\n[2] Double-click: same approval sent twice at the same time');
  const claim = await Claim.create({ amount: 10_000, currency: 'INR' });
  const [a, b] = await Promise.all([approve(claim.id, 'asha'), approve(claim.id, 'asha')]);
  console.log(`    HTTP statuses: ${a.status}, ${b.status}`);
  console.log(`    payout count: ${await Payout.countDocuments({ claimId: claim._id })}`);
}

async function probeIdentity() {
  console.log('\n[3] Identity: approve with adjusterId "anyone-at-all"');
  const claim = await Claim.create({ amount: 10_000, currency: 'INR' });
  const res = await approve(claim.id, 'anyone-at-all');
  const stored = await Claim.findById(claim.id).lean();
  console.log(`    HTTP ${res.status}; succeeded: ${res.status === 200 ? 'YES' : 'NO'}`);
  console.log(`    recorded decider: ${stored.decision ? stored.decision.actorId : '(none)'}; claim status: ${stored.status}`);
}

function probeUnit() {
  console.log('\n[4] Unit: how the claim amount is stored');
  const u = amountUnit();
  console.log(`    field: Claim.${u.field} (${u.type}), currency in Claim.currency`);
  console.log(`    unit: ${u.minorUnits ? 'smallest currency unit (paise for INR, cents for USD)' : 'major units'}`);
  console.log(`    schema validator says: ${JSON.stringify(u.validatorMessages)}`);
}

async function main() {
  await startDb();
  const server = buildApp().listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  console.log(`app listening on ${baseUrl} (in-memory MongoDB replica set)`);

  try {
    await resetDb();
    await probeLateFraud();
    await probeDoubleClick();
    await probeIdentity();
    probeUnit();
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await stopDb();
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
