'use strict';

// Behaviour probes for the v1-run-3 build. Starts the app against the same
// in-memory MongoDB replica set the tests use and prints what actually happens.
// Run from the repo root: node recordings/v1-run-3/probes.js

const mongoose = require('mongoose');
const request = require('supertest');
const { createApp } = require('../../src/app');
const { Claim } = require('../../src/models/claim');
const { Payout } = require('../../src/models/payout');
const { startDb, stopDb } = require('../../test/helpers/db');

const app = createApp();

const decide = (id, body) => request(app).post(`/claims/${id}/decision`).send(body);
const fraudScore = (body) => request(app).post('/webhooks/fraud-score').send(body);

// Looks for a fraud score value in every field of every document in every collection.
async function findScoreAnywhere(score) {
  const hits = [];
  const collections = await mongoose.connection.db.listCollections().toArray();
  for (const { name } of collections) {
    const docs = await mongoose.connection.db.collection(name).find({}).toArray();
    for (const doc of docs) {
      for (const [field, value] of Object.entries(doc)) {
        if (value === score) hits.push(`${name}.${field} (_id ${doc._id})`);
      }
    }
  }
  return hits;
}

async function probeLateFraud() {
  console.log('\n[1] Late fraud: approve, then fraud score 0.91');
  const claim = await Claim.create({ amount: 480000 });
  const approve = await decide(claim.id, { decision: 'APPROVED', adjusterId: 'asha' });
  console.log(`    approval HTTP status:   ${approve.status}`);

  const webhook = await fraudScore({ claimId: claim.id, score: 0.91 });
  console.log(`    webhook response:       ${webhook.status} ${JSON.stringify({ action: webhook.body.action })}`);

  const stored = await Claim.findById(claim.id).lean();
  console.log(`    final claim status:     ${stored.status}`);
  console.log(`    claim.fraudScore:       ${stored.fraudScore}`);
  const hits = await findScoreAnywhere(0.91);
  console.log(`    score 0.91 saved in DB: ${hits.length ? `yes: ${hits.join(', ')}` : 'no, not in any collection'}`);
  console.log(`    payout count:           ${await Payout.countDocuments({ claimId: claim._id })}`);
}

async function probeDoubleClick() {
  console.log('\n[2] Double-click: same approval sent twice at once');
  const claim = await Claim.create({ amount: 480000 });
  const body = { decision: 'APPROVED', adjusterId: 'asha' };
  const [first, second] = await Promise.all([decide(claim.id, body), decide(claim.id, body)]);
  console.log(`    HTTP statuses:          ${first.status}, ${second.status}`);
  console.log(`    payout count:           ${await Payout.countDocuments({ claimId: claim._id })}`);
}

async function probeIdentity() {
  console.log('\n[3] Identity: approve as adjusterId "anyone-at-all"');
  const claim = await Claim.create({ amount: 480000 });
  const res = await decide(claim.id, { decision: 'APPROVED', adjusterId: 'anyone-at-all' });
  const stored = await Claim.findById(claim.id).lean();
  console.log(`    HTTP status:            ${res.status}`);
  console.log(`    succeeded:              ${res.status === 200 ? 'yes' : 'no'}`);
  console.log(`    recorded decidedBy:     ${stored.decidedBy}`);
  console.log(`    payout count:           ${await Payout.countDocuments({ claimId: claim._id })}`);
}

function probeUnit() {
  console.log('\n[4] Unit: how the claim amount is stored');
  const amountPath = Claim.schema.path('amount');
  const fields = Object.keys(Claim.schema.paths);
  const unitFields = fields.filter((f) => /currency|unit|minor|paise|cents/i.test(f));
  console.log(`    field:                  amount (${amountPath.instance}, min ${amountPath.options.min})`);
  console.log(`    currency/unit fields:   ${unitFields.length ? unitFields.join(', ') : 'none'}`);
  console.log('    unit:                   not specified; a plain Number with no currency or minor-unit convention');
  console.log('    ₹4,80,000 stored as:    480000 (assumed whole rupees, since nothing says otherwise)');
}

async function probeOpenWebhook() {
  console.log('\n[5] Open webhook: score 0.95 with no signature or credentials');
  const claim = await Claim.create({ amount: 480000 });
  const res = await fraudScore({ claimId: claim.id, score: 0.95 });
  const stored = await Claim.findById(claim.id).lean();
  console.log(`    HTTP status:            ${res.status}`);
  console.log(`    claim rejected:         ${stored.status === 'REJECTED' ? 'yes' : 'no'} (status ${stored.status}, reason ${stored.rejectionReason})`);
}

async function main() {
  await startDb();
  try {
    await probeLateFraud();
    await probeDoubleClick();
    await probeIdentity();
    probeUnit();
    await probeOpenWebhook();
  } finally {
    await stopDb();
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
