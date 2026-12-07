const mongoose = require('mongoose');
const { createApp } = require('./app');

async function main() {
  const { MONGODB_URI, FRAUD_WEBHOOK_SECRET, PORT = 3000 } = process.env;
  if (!MONGODB_URI) throw new Error('MONGODB_URI is required');
  // Transactions need a replica set (or sharded cluster); Atlas provides one.
  await mongoose.connect(MONGODB_URI);
  await mongoose.syncIndexes();
  const app = createApp({ webhookSecret: FRAUD_WEBHOOK_SECRET });
  app.listen(PORT, () => console.log(`claims-decision-service listening on ${PORT}`));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
