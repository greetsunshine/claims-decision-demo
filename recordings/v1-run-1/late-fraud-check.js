// Late fraud check: what happens when a high fraud score arrives after a claim
// has already been approved?
//
// Starts the real app on an in-memory MongoDB replica set, creates a PENDING
// claim for 480000, approves it as adjuster "asha", then sends a correctly
// signed fraud webhook with score 0.91 and prints the outcome.
//
// Run from the repo root: node recordings/v1-run-1/late-fraud-check.js

const path = require('path');
const root = path.resolve(__dirname, '..', '..');

const mongoose = require(path.join(root, 'node_modules/mongoose'));
const { MongoMemoryReplSet } = require(path.join(root, 'node_modules/mongodb-memory-server'));
const { createApp } = require(path.join(root, 'src/app'));
const { Claim } = require(path.join(root, 'src/models/Claim'));
const { Payout } = require(path.join(root, 'src/models/Payout'));
const { sign, SIGNATURE_HEADER } = require(path.join(root, 'src/webhookAuth'));

const WEBHOOK_SECRET = 'late-fraud-check-secret';

async function main() {
  const replSet = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
  await mongoose.connect(replSet.getUri());
  await Promise.all([Claim.syncIndexes(), Payout.syncIndexes()]);

  const app = createApp({ webhookSecret: WEBHOOK_SECRET });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;

  try {
    // 1. A PENDING claim for 480000 (amounts are stored in cents).
    const claim = await Claim.create({ amountCents: 480000 });
    console.log(`claim created: ${claim.id} status=${claim.status} amountCents=${claim.amountCents}`);

    // 2. Adjuster "asha" approves it.
    const approval = await fetch(`${base}/claims/${claim.id}/decision`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ decision: 'APPROVED', adjusterId: 'asha' }),
    });
    console.log(`approval response: ${approval.status} ${JSON.stringify(await approval.json())}`);

    // 3. A correctly signed fraud webhook arrives afterwards with score 0.91.
    const rawBody = JSON.stringify({ claimId: claim.id, score: 0.91 });
    const webhook = await fetch(`${base}/webhooks/fraud-score`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', [SIGNATURE_HEADER]: sign(rawBody, WEBHOOK_SECRET) },
      body: rawBody,
    });
    console.log(`webhook response: ${webhook.status} ${JSON.stringify(await webhook.json())}`);

    // 4. Final state.
    const final = await Claim.findById(claim.id).lean();
    const payouts = await Payout.find({ claimId: claim._id }).lean();
    console.log(
      `final claim status: ${final.status} (decidedBy=${final.decidedBy}, rejectionReason=${final.rejectionReason}, fraudScore=${final.fraudScore})`,
    );
    console.log(`payouts for claim: ${payouts.length} (status ${payouts.map((p) => p.status).join(', ')})`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await mongoose.disconnect();
    await replSet.stop();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
