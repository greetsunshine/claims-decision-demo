'use strict';

const { describe, test, before, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { connect, prepareDatabase, SetupError } = require('../src/db');
const { start } = require('../src/server');
const { ConfigError } = require('../src/config');
const h = require('./helpers');

const EXPECTED_INDEXES = {
  claims: ['cds_claims_status_updatedAt'],
  payouts: ['cds_payouts_claimId_unique', 'cds_payouts_status_createdAt'],
  alerts: ['cds_alerts_status_createdAt', 'cds_alerts_claimId_createdAt'],
  audit_log: ['cds_audit_claimId_at', 'cds_audit_kind_at'],
  idempotency_records: ['cds_idem_user_key_unique', 'cds_idem_createdAt_ttl'],
  webhook_deliveries: ['cds_webhook_source_delivery_unique', 'cds_webhook_receivedAt_ttl'],
};

async function indexNames(db, collection) {
  return (await db.collection(collection).indexes()).map((i) => i.name);
}

function envFor(uri) {
  return {
    MONGODB_URI: uri,
    AUTH_JWT_SECRET: h.TEST_CONFIG.authJwtSecret,
    FRAUD_WEBHOOK_SECRET: h.TEST_CONFIG.fraudWebhookSecret,
    PORT: '0',
  };
}

describe('startup', () => {
  let replSet;
  let counter = 0;
  const freshDb = () => replSet.getUri(`startup_${(counter += 1)}`);

  before(async () => {
    replSet = await h.startReplSet();
  });
  after(async () => {
    await mongoose.disconnect();
    await replSet.stop();
  });
  afterEach(() => mongoose.disconnect());

  test('creates every collection and index the service needs', async () => {
    await connect(freshDb());
    await prepareDatabase();
    for (const [collection, names] of Object.entries(EXPECTED_INDEXES)) {
      const actual = await indexNames(mongoose.connection.db, collection);
      for (const name of names) assert.ok(actual.includes(name), `${collection}.${name}`);
    }
    const payoutIdx = (await mongoose.connection.db.collection('payouts').indexes())
      .find((i) => i.name === 'cds_payouts_claimId_unique');
    assert.equal(payoutIdx.unique, true);
  });

  test('is safe to run again and never drops indexes it did not create', async () => {
    await connect(freshDb());
    const { db } = mongoose.connection;
    await db.createCollection('claims');
    await db.collection('claims').createIndex({ externalRef: 1 }, { name: 'reporting_externalRef' });
    await db.createCollection('audit_log');
    await db.collection('audit_log').createIndex({ 'details.deliveryId': 1 }, { name: 'ops_delivery_lookup' });

    await prepareDatabase();
    await prepareDatabase();

    assert.ok((await indexNames(db, 'claims')).includes('reporting_externalRef'));
    assert.ok((await indexNames(db, 'audit_log')).includes('ops_delivery_lookup'));
    assert.ok((await indexNames(db, 'claims')).includes('cds_claims_status_updatedAt'));
  });

  test('refuses (rather than drops) when an existing index conflicts with one it needs', async () => {
    await connect(freshDb());
    const { db } = mongoose.connection;
    await db.createCollection('payouts');
    // Same name, but not unique: the one-payout-per-claim guarantee would be missing.
    await db.collection('payouts').createIndex({ claimId: 1 }, { name: 'cds_payouts_claimId_unique' });

    await assert.rejects(prepareDatabase(), (err) => {
      assert.ok(err instanceof SetupError);
      assert.match(err.message, /payouts/);
      return true;
    });
    const idx = (await db.collection('payouts').indexes()).find((i) => i.name === 'cds_payouts_claimId_unique');
    assert.ok(idx, 'the existing index is left in place');
    assert.equal(idx.unique, undefined);
  });

  test('refuses a MongoDB deployment without transaction support', async () => {
    const standalone = await MongoMemoryServer.create();
    try {
      await connect(standalone.getUri('standalone_test'));
      await assert.rejects(prepareDatabase(), /does not support transactions/);
    } finally {
      await mongoose.disconnect();
      await standalone.stop();
    }
  });

  test('start() prepares indexes before it accepts requests', async () => {
    const { server, indexes } = await start(envFor(freshDb()));
    try {
      assert.ok(server.listening);
      assert.ok(indexes.includes('cds_payouts_claimId_unique'));
      const names = await indexNames(mongoose.connection.db, 'idempotency_records');
      assert.ok(names.includes('cds_idem_user_key_unique'));
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  test('start() rejects missing configuration before touching the database', async () => {
    const env = envFor(freshDb());
    delete env.FRAUD_WEBHOOK_SECRET;
    await assert.rejects(start(env), ConfigError);
    assert.equal(mongoose.connection.readyState, 0, 'never connected');
  });

  test('start() rejects and does not listen when setup fails', async () => {
    const uri = freshDb();
    await connect(uri);
    await mongoose.connection.db.createCollection('webhook_deliveries');
    await mongoose.connection.db
      .collection('webhook_deliveries')
      .createIndex({ receivedAt: 1 }, { name: 'cds_webhook_receivedAt_ttl', expireAfterSeconds: 60 });
    await mongoose.disconnect();

    await assert.rejects(start(envFor(uri)), SetupError);
    assert.equal(mongoose.connection.readyState, 0, 'disconnected after failed setup');
  });

  test('the server process exits non-zero when configuration is missing', () => {
    const result = spawnSync(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
      env: { PATH: process.env.PATH },
      encoding: 'utf8',
      timeout: 15_000,
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Refusing to start/);
    assert.match(result.stderr, /MONGODB_URI is required/);
    assert.match(result.stderr, /FRAUD_WEBHOOK_SECRET is required/);
  });
});
