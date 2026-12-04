'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const { authenticateBearer, isAdjuster } = require('../src/auth');
const { makeToken, TEST_CONFIG } = require('./helpers');

const secret = TEST_CONFIG.authJwtSecret;

test('accepts a valid HS256 token and takes identity from it', () => {
  const result = authenticateBearer(`Bearer ${makeToken({ sub: 'u-7', name: 'Ravi' })}`, secret);
  assert.equal(result.ok, true);
  assert.deepEqual(result.user, { userId: 'u-7', name: 'Ravi', roles: ['adjuster'] });
  assert.equal(isAdjuster(result.user), true);
});

test('a user without the adjuster role is authenticated but not an adjuster', () => {
  const result = authenticateBearer(`Bearer ${makeToken({ roles: ['viewer'] })}`, secret);
  assert.equal(result.ok, true);
  assert.equal(isAdjuster(result.user), false);
});

test('rejects missing and malformed headers', () => {
  assert.equal(authenticateBearer(undefined, secret).code, 'MISSING_TOKEN');
  assert.equal(authenticateBearer('', secret).code, 'MISSING_TOKEN');
  assert.equal(authenticateBearer('Basic abc', secret).code, 'MALFORMED_TOKEN');
  assert.equal(authenticateBearer(`Token ${makeToken()}`, secret).code, 'MALFORMED_TOKEN');
});

test('rejects tokens signed with another secret', () => {
  const token = makeToken({ secret: 'someone-elses-secret-0123456789abcdef' });
  assert.equal(authenticateBearer(`Bearer ${token}`, secret).code, 'INVALID_TOKEN');
});

test('rejects expired tokens', () => {
  const token = makeToken({ expiresIn: -10 });
  assert.equal(authenticateBearer(`Bearer ${token}`, secret).code, 'TOKEN_EXPIRED');
});

test('rejects tokens without exp or sub', () => {
  assert.equal(authenticateBearer(`Bearer ${makeToken({ expiresIn: null })}`, secret).code, 'INVALID_TOKEN');
  const noSub = jwt.sign({ roles: ['adjuster'] }, secret, { algorithm: 'HS256', expiresIn: '5m' });
  assert.equal(authenticateBearer(`Bearer ${noSub}`, secret).code, 'INVALID_TOKEN');
});

test('rejects unsigned (alg=none) and other-algorithm tokens', () => {
  const encode = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const none = `${encode({ alg: 'none', typ: 'JWT' })}.${encode({ sub: 'x', roles: ['adjuster'], exp: 9999999999 })}.sig`;
  assert.equal(authenticateBearer(`Bearer ${none}`, secret).code, 'INVALID_TOKEN');
  const hs512 = makeToken({ algorithm: 'HS512' });
  assert.equal(authenticateBearer(`Bearer ${hs512}`, secret).code, 'INVALID_TOKEN');
});
