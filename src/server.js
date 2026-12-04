'use strict';

const mongoose = require('mongoose');
const { createApp } = require('./app');

const PORT = Number(process.env.PORT) || 3000;
const MONGODB_URI = process.env.MONGODB_URI;

async function main() {
  if (!MONGODB_URI) {
    throw new Error('MONGODB_URI is required (must point at a replica set: approvals use transactions)');
  }
  await mongoose.connect(MONGODB_URI);
  createApp().listen(PORT, () => console.log(`claims decision service listening on ${PORT}`));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
