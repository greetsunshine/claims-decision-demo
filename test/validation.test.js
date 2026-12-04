'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const v = require('../src/validation');

test('decision body accepts exactly APPROVED or REJECTED', () => {
  assert.deepEqual(v.validateDecisionBody({ decision: 'APPROVED' }), { ok: true, value: { decision: 'APPROVED' } });
  assert.equal(v.validateDecisionBody({ decision: 'REJECTED' }).ok, true);
  for (const bad of [{}, { decision: 'approved' }, { decision: 'PENDING' }, { decision: null }, [], null, 'APPROVED']) {
    assert.equal(v.validateDecisionBody(bad).ok, false, JSON.stringify(bad));
  }
});

test('decision body rejects identity or any other extra field', () => {
  const result = v.validateDecisionBody({ decision: 'APPROVED', adjusterId: 'someone-else' });
  assert.equal(result.ok, false);
  assert.match(result.message, /adjusterId/);
});

test('fraud score body requires a claim id and a score in [0, 1]', () => {
  const claimId = '64b7f0c2a1b2c3d4e5f60718';
  assert.equal(v.validateFraudScoreBody({ claimId, score: 0 }).ok, true);
  assert.equal(v.validateFraudScoreBody({ claimId, score: 1 }).ok, true);
  for (const bad of [
    { claimId, score: 1.01 }, { claimId, score: -0.1 }, { claimId, score: '0.9' }, { claimId },
    { score: 0.9 }, { claimId: 'abc', score: 0.9 }, { claimId, score: 0.9, extra: true },
  ]) {
    assert.equal(v.validateFraudScoreBody(bad).ok, false, JSON.stringify(bad));
  }
});

test('idempotency keys must be present and printable', () => {
  assert.equal(v.validateIdempotencyKey('a1b2-c3').ok, true);
  assert.equal(v.validateIdempotencyKey(undefined).ok, false);
  assert.equal(v.validateIdempotencyKey('').ok, false);
  assert.equal(v.validateIdempotencyKey('has space').ok, false);
  assert.equal(v.validateIdempotencyKey('x'.repeat(256)).ok, false);
});

test('JSON parsing reports bad or empty bodies', () => {
  assert.equal(v.parseJsonBody(Buffer.from('{"a":1}')).ok, true);
  assert.equal(v.parseJsonBody(Buffer.from('{oops')).ok, false);
  assert.equal(v.parseJsonBody(Buffer.alloc(0)).ok, false);
  assert.equal(v.parseJsonBody(undefined).ok, false);
});

test('claim ids must be 24-char hex ObjectIds', () => {
  assert.equal(v.isValidObjectId('64b7f0c2a1b2c3d4e5f60718'), true);
  assert.equal(v.isValidObjectId('not-an-id'), false);
  assert.equal(v.isValidObjectId('aaaaaaaaaaaa'), false); // 12-char strings are valid ObjectIds to Mongoose
});
