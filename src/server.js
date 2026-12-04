'use strict';

const mongoose = require('mongoose');
const { createApp } = require('./app');

async function main() {
  const { MONGODB_URI, FRAUD_WEBHOOK_SECRET, PORT = '3000' } = process.env;
  if (!MONGODB_URI) throw new Error('MONGODB_URI is required');
  if (!FRAUD_WEBHOOK_SECRET) throw new Error('FRAUD_WEBHOOK_SECRET is required');

  // Transactions (approval + payout) need MongoDB running as a replica set.
  await mongoose.connect(MONGODB_URI);
  // createIndexes only adds missing indexes; it never drops existing ones.
  const { Claim } = require('./models/Claim');
  const { Payout } = require('./models/Payout');
  await Promise.all([Claim.createIndexes(), Payout.createIndexes()]);

  const app = createApp({ fraudWebhookSecret: FRAUD_WEBHOOK_SECRET });
  app.listen(Number(PORT), () => console.log(`claims-decision-service listening on :${PORT}`));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
