'use strict';

const { randomUUID } = require('node:crypto');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
const request = require('supertest');
const { MongoMemoryReplSet } = require('mongodb-memory-server');
const { connect, prepareDatabase } = require('../src/db');
const { createApp } = require('../src/app');
const { computeSignature } = require('../src/webhookSignature');
const models = require('../src/models');

const TEST_CONFIG = Object.freeze({
  mongoUri: 'mongodb://unused',
  authJwtSecret: 'test-auth-jwt-secret-0123456789abcdef0123',
  fraudWebhookSecret: 'test-fraud-webhook-secret-0123456789abcdef',
  port: 0,
});

async function startReplSet() {
  return MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
}

/** Starts a single-node replica set (transactions need one), connects and prepares the schema. */
async function startDb(dbName = 'claims_test') {
  const replSet = await startReplSet();
  await connect(replSet.getUri(dbName));
  await prepareDatabase();
  return replSet;
}

async function stopDb(replSet) {
  await mongoose.disconnect();
  if (replSet) await replSet.stop();
}

/** Test-only wipe through the raw driver (the audit model itself refuses deletes). */
async function resetDb() {
  for (const model of models.ALL_MODELS) await model.collection.deleteMany({});
}

function makeApp() {
  return createApp({ config: TEST_CONFIG });
}

function makeToken({
  sub = 'adj-001',
  name = 'Asha Adjuster',
  roles = ['adjuster'],
  expiresIn = '5m',
  secret = TEST_CONFIG.authJwtSecret,
  algorithm = 'HS256',
  extra = {},
} = {}) {
  const payload = { name, roles, ...extra };
  const options = { algorithm, subject: sub };
  if (expiresIn !== null) options.expiresIn = expiresIn;
  return jwt.sign(payload, secret, options);
}

async function createClaim(overrides = {}) {
  const [claim] = await models.Claim.create([{ amountPaise: 1_250_050, currency: 'INR', ...overrides }]);
  return claim;
}

/** Inserts a claim bypassing Mongoose validation, to simulate legacy or corrupt data. */
async function insertRawClaim(doc) {
  const _id = new mongoose.Types.ObjectId();
  await models.Claim.collection.insertOne({ _id, status: 'PENDING', fraudScores: [], ...doc });
  return _id;
}

function decide(app, claimId, decision, { token = makeToken(), key = randomUUID(), body } = {}) {
  let req = request(app).post(`/claims/${claimId}/decision`).set('Content-Type', 'application/json');
  if (token !== null) req = req.set('Authorization', `Bearer ${token}`);
  if (key !== null) req = req.set('Idempotency-Key', key);
  return req.send(body !== undefined ? body : JSON.stringify({ decision }));
}

function nowSeconds() {
  return Math.floor(Date.now() / 1000);
}

/** Sends a correctly signed fraud-score delivery unless told otherwise. */
function sendFraudScore(app, payload, {
  rawBody = JSON.stringify(payload),
  timestamp = String(nowSeconds()),
  deliveryId = `dlv_${randomUUID()}`,
  secret = TEST_CONFIG.fraudWebhookSecret,
  signature,
  omit = [],
} = {}) {
  const sig = signature ?? computeSignature({ secret, timestamp, deliveryId, rawBody: Buffer.from(rawBody) });
  let req = request(app).post('/webhooks/fraud-score').set('Content-Type', 'application/json');
  if (!omit.includes('signature')) req = req.set('X-Signature', sig);
  if (!omit.includes('timestamp')) req = req.set('X-Timestamp', timestamp);
  if (!omit.includes('deliveryId')) req = req.set('X-Delivery-Id', deliveryId);
  return req.send(rawBody);
}

async function auditEntries(filter = {}) {
  return models.AuditLog.find(filter).sort({ at: 1, _id: 1 }).lean();
}

/** Silences expected console.error output from the 500 path while fn runs. */
async function quietly(fn) {
  const original = console.error;
  console.error = () => {};
  try {
    return await fn();
  } finally {
    console.error = original;
  }
}

module.exports = {
  TEST_CONFIG,
  startReplSet,
  startDb,
  stopDb,
  resetDb,
  makeApp,
  makeToken,
  createClaim,
  insertRawClaim,
  decide,
  sendFraudScore,
  nowSeconds,
  auditEntries,
  quietly,
  models,
};
