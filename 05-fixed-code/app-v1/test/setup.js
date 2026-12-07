const mongoose = require('mongoose');
const { MongoMemoryReplSet } = require('mongodb-memory-server');
const { Claim } = require('../src/models/Claim');
const { Payout } = require('../src/models/Payout');

let replSet;

async function startDb() {
  // A replica set, not a standalone server, because decisions use transactions.
  replSet = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
  // mongodb driver 7.9 loads `os` via dynamic import(), which Jest's CommonJS sandbox
  // does not support; the driver then sends an empty handshake and the server refuses
  // it. Supplying `os` directly avoids that. Not needed outside Jest.
  await mongoose.connect(replSet.getUri(), { runtimeAdapters: { os: require('os') } });
  await Promise.all([Claim.syncIndexes(), Payout.syncIndexes()]);
}

async function stopDb() {
  await mongoose.disconnect();
  if (replSet) await replSet.stop();
}

async function clearDb() {
  await Promise.all([Claim.deleteMany({}), Payout.deleteMany({})]);
}

module.exports = { startDb, stopDb, clearDb };
