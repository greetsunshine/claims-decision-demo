'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { computeSignature, verifyWebhookSignature } = require('../src/webhookSignature');

const secret = 'webhook-secret-0123456789abcdef0123456789';
const rawBody = Buffer.from('{"claimId":"64b7f0c2a1b2c3d4e5f60718","score":0.9}');
const nowMs = 1_800_000_000_000;
const timestamp = String(nowMs / 1000);
const deliveryId = 'dlv_123';

function headersFor(overrides = {}) {
  return {
    'x-signature': computeSignature({ secret, timestamp, deliveryId, rawBody }),
    'x-timestamp': timestamp,
    'x-delivery-id': deliveryId,
    ...overrides,
  };
}

function verify(headers, body = rawBody, at = nowMs) {
  return verifyWebhookSignature({ headers, rawBody: body, secret, nowMs: at });
}

test('accepts a correctly signed, fresh delivery', () => {
  const result = verify(headersFor());
  assert.equal(result.ok, true);
  assert.equal(result.deliveryId, deliveryId);
  assert.equal(result.signedAt.getTime(), nowMs);
});

test('signature is sha256= followed by HMAC-SHA256 hex over timestamp.deliveryId.body', () => {
  const crypto = require('node:crypto');
  const expected = crypto.createHmac('sha256', secret).update(`${timestamp}.${deliveryId}.${rawBody}`).digest('hex');
  assert.equal(computeSignature({ secret, timestamp, deliveryId, rawBody }), `sha256=${expected}`);
});

test('rejects missing headers', () => {
  assert.equal(verify(headersFor({ 'x-signature': undefined })).reason, 'MISSING_SIGNATURE');
  assert.equal(verify(headersFor({ 'x-timestamp': undefined })).reason, 'MISSING_TIMESTAMP');
  assert.equal(verify(headersFor({ 'x-delivery-id': undefined })).reason, 'MISSING_DELIVERY_ID');
});

test('rejects a tampered body, timestamp or delivery id', () => {
  assert.equal(verify(headersFor(), Buffer.from('{"claimId":"64b7f0c2a1b2c3d4e5f60718","score":0.1}')).reason, 'INVALID_SIGNATURE');
  assert.equal(verify(headersFor({ 'x-timestamp': String(Number(timestamp) + 1) })).reason, 'INVALID_SIGNATURE');
  assert.equal(verify(headersFor({ 'x-delivery-id': 'dlv_124' })).reason, 'INVALID_SIGNATURE');
});

test('rejects a signature made with another secret', () => {
  const sig = computeSignature({ secret: 'other-secret-0123456789abcdef0123456', timestamp, deliveryId, rawBody });
  assert.equal(verify(headersFor({ 'x-signature': sig })).reason, 'INVALID_SIGNATURE');
});

test('rejects malformed signature, timestamp and delivery id formats', () => {
  assert.equal(verify(headersFor({ 'x-signature': 'abc' })).reason, 'MALFORMED_SIGNATURE');
  const bare = computeSignature({ secret, timestamp, deliveryId, rawBody }).slice('sha256='.length);
  assert.equal(verify(headersFor({ 'x-signature': bare })).reason, 'MALFORMED_SIGNATURE');
  assert.equal(verify(headersFor({ 'x-timestamp': '2026-12-04T10:00:00Z' })).reason, 'MALFORMED_TIMESTAMP');
  assert.equal(verify(headersFor({ 'x-delivery-id': 'has.dot' })).reason, 'MALFORMED_DELIVERY_ID');
  assert.equal(verify(headersFor({ 'x-delivery-id': 'x'.repeat(129) })).reason, 'MALFORMED_DELIVERY_ID');
});

test('rejects repeated headers', () => {
  const h = headersFor();
  assert.equal(verify({ ...h, 'x-signature': [h['x-signature'], h['x-signature']] }).reason, 'MISSING_SIGNATURE');
});

test('accepts deliveries up to 5 minutes old or ahead, rejects beyond', () => {
  assert.equal(verify(headersFor(), rawBody, nowMs + 300_000).ok, true);
  assert.equal(verify(headersFor(), rawBody, nowMs - 300_000).ok, true);
  assert.equal(verify(headersFor(), rawBody, nowMs + 301_000).reason, 'TIMESTAMP_OUT_OF_TOLERANCE');
  assert.equal(verify(headersFor(), rawBody, nowMs - 301_000).reason, 'TIMESTAMP_OUT_OF_TOLERANCE');
});
