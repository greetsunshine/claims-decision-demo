'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadConfig, ConfigError } = require('../src/config');

const VALID = {
  MONGODB_URI: 'mongodb://localhost:27017/claims?replicaSet=rs0',
  AUTH_JWT_SECRET: 'a'.repeat(32),
  FRAUD_WEBHOOK_SECRET: 'b'.repeat(32),
};

test('accepts a complete configuration and defaults PORT to 3000', () => {
  const config = loadConfig(VALID);
  assert.equal(config.mongoUri, VALID.MONGODB_URI);
  assert.equal(config.port, 3000);
  assert.ok(Object.isFrozen(config));
});

test('reports every missing required variable at once', () => {
  assert.throws(() => loadConfig({}), (err) => {
    assert.ok(err instanceof ConfigError);
    assert.deepEqual(err.problems, [
      'MONGODB_URI is required',
      'AUTH_JWT_SECRET is required',
      'FRAUD_WEBHOOK_SECRET is required',
    ]);
    return true;
  });
});

for (const name of Object.keys(VALID)) {
  test(`refuses when ${name} is missing`, () => {
    const env = { ...VALID };
    delete env[name];
    assert.throws(() => loadConfig(env), ConfigError);
  });
}

test('refuses short secrets', () => {
  assert.throws(() => loadConfig({ ...VALID, FRAUD_WEBHOOK_SECRET: 'short' }), /at least 32 characters/);
  assert.throws(() => loadConfig({ ...VALID, AUTH_JWT_SECRET: 'short' }), /at least 32 characters/);
});

test('refuses the same secret for tokens and webhooks', () => {
  assert.throws(
    () => loadConfig({ ...VALID, FRAUD_WEBHOOK_SECRET: VALID.AUTH_JWT_SECRET }),
    /must be different/,
  );
});

test('refuses a malformed MONGODB_URI and PORT', () => {
  assert.throws(() => loadConfig({ ...VALID, MONGODB_URI: 'localhost:27017' }), /must start with mongodb/);
  assert.throws(() => loadConfig({ ...VALID, PORT: 'abc' }), /PORT must be an integer/);
  assert.throws(() => loadConfig({ ...VALID, PORT: '70000' }), /PORT must be an integer/);
});
