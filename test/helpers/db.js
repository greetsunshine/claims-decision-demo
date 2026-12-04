'use strict';

const mongoose = require('mongoose');
const { MongoMemoryReplSet } = require('mongodb-memory-server');
const { Claim } = require('../../src/models/claim');
const { Payout } = require('../../src/models/payout');

let replSet;

// A replica set, not a standalone server: approvals run in a transaction.
async function startDb() {
  replSet = await MongoMemoryReplSet.create({
    replSet: { count: 1, storageEngine: 'wiredTiger' },
    binary: { version: process.env.MONGOMS_VERSION || '8.0.14' },
  });
  await mongoose.connect(replSet.getUri());
  // Create collections and the unique payout index up front: index builds can
  // conflict with transactions that would otherwise create them implicitly.
  await Promise.all([Claim.init(), Payout.init()]);
}

async function clearDb() {
  await Promise.all([Claim.deleteMany({}), Payout.deleteMany({})]);
}

async function stopDb() {
  await mongoose.disconnect();
  if (replSet) await replSet.stop();
}

function createClaim(overrides = {}) {
  return Claim.create({ amount: 1250.5, ...overrides });
}

module.exports = { startDb, clearDb, stopDb, createClaim };
