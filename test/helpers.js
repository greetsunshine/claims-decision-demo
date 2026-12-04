'use strict';

const mongoose = require('mongoose');
const request = require('supertest');
const { MongoMemoryReplSet } = require('mongodb-memory-server');
const { createApp } = require('../src/app');
const { Claim } = require('../src/models/Claim');
const { Payout } = require('../src/models/Payout');
const { sign, SIGNATURE_HEADER } = require('../src/webhookSignature');

const WEBHOOK_SECRET = 'test-webhook-secret';

let replSet;

// A replica set (not a standalone server) because approval + payout run in a
// transaction, which standalone MongoDB does not support. Test commands are
// enabled so tests can inject server-side failures with failpoints.
async function startDb() {
  replSet = await MongoMemoryReplSet.create({
    replSet: { count: 1, storageEngine: 'wiredTiger', args: ['--setParameter', 'enableTestCommands=1'] },
  });
  await mongoose.connect(replSet.getUri());
  await Promise.all([Claim.createCollection(), Payout.createCollection()]);
  await Promise.all([Claim.createIndexes(), Payout.createIndexes()]);
}

async function stopDb() {
  await mongoose.disconnect();
  if (replSet) await replSet.stop();
}

async function resetDb() {
  await Promise.all([Claim.deleteMany({}), Payout.deleteMany({})]);
}

// Makes the server fail the next `times` commitTransaction calls with a
// transient error, which forces the driver to rerun the whole transaction.
async function failNextCommits(times = 1) {
  await mongoose.connection.db.admin().command({
    configureFailPoint: 'failCommand',
    mode: { times },
    data: { failCommands: ['commitTransaction'], errorCode: 112, errorLabels: ['TransientTransactionError'] },
  });
}

async function clearFailpoints() {
  await mongoose.connection.db.admin().command({ configureFailPoint: 'failCommand', mode: 'off' });
}

function buildApp() {
  const silentLogger = { error: () => {} };
  return createApp({ fraudWebhookSecret: WEBHOOK_SECRET, logger: silentLogger });
}

function createClaim(overrides = {}) {
  return Claim.create({ amount: 125_000, currency: 'USD', ...overrides });
}

function postDecision(app, id, body) {
  return request(app).post(`/claims/${id}/decision`).send(body);
}

function postFraudScore(app, body, { secret = WEBHOOK_SECRET } = {}) {
  const raw = typeof body === 'string' ? body : JSON.stringify(body);
  return request(app)
    .post('/webhooks/fraud-score')
    .set('Content-Type', 'application/json')
    .set(SIGNATURE_HEADER, sign(Buffer.from(raw), secret))
    .send(raw);
}

const newId = () => new mongoose.Types.ObjectId().toString();

module.exports = {
  WEBHOOK_SECRET,
  startDb,
  stopDb,
  resetDb,
  failNextCommits,
  clearFailpoints,
  buildApp,
  createClaim,
  postDecision,
  postFraudScore,
  newId,
};
