'use strict';

const crypto = require('node:crypto');

/**
 * Fraud webhook signing contract
 * ------------------------------
 * Headers:
 *   X-Timestamp:   Unix time in seconds when the sender signed the delivery.
 *   X-Delivery-Id: Unique id for this delivery: 1-128 chars of [A-Za-z0-9_:-].
 *   X-Signature:   "sha256=" + hex(HMAC-SHA256(FRAUD_WEBHOOK_SECRET,
 *                     `${timestamp}.${deliveryId}.` + rawBody))
 *
 * The delivery id may not contain "." and the timestamp is digits only, so the
 * signed string splits one way only. A body cannot be moved into the id.
 */

const SIGNATURE_TOLERANCE_SECONDS = 5 * 60;
const DELIVERY_ID_RE = /^[A-Za-z0-9_:-]{1,128}$/;
const TIMESTAMP_RE = /^\d{1,12}$/;
const SIGNATURE_RE = /^sha256=([0-9a-f]{64})$/;

function computeSignature({ secret, timestamp, deliveryId, rawBody }) {
  const mac = crypto.createHmac('sha256', secret);
  mac.update(`${timestamp}.${deliveryId}.`);
  mac.update(rawBody);
  return `sha256=${mac.digest('hex')}`;
}

function header(headers, name) {
  const value = headers[name];
  return Array.isArray(value) ? undefined : value; // repeated headers are rejected
}

/**
 * Returns { ok: true, deliveryId, signedAt } or { ok: false, reason }.
 * Replay protection (already-seen delivery ids) is enforced by the caller,
 * atomically with processing the delivery.
 */
function verifyWebhookSignature({ headers, rawBody, secret, nowMs = Date.now() }) {
  const signature = header(headers, 'x-signature');
  const timestamp = header(headers, 'x-timestamp');
  const deliveryId = header(headers, 'x-delivery-id');

  if (!signature) return { ok: false, reason: 'MISSING_SIGNATURE' };
  if (!timestamp) return { ok: false, reason: 'MISSING_TIMESTAMP' };
  if (!deliveryId) return { ok: false, reason: 'MISSING_DELIVERY_ID' };
  if (!TIMESTAMP_RE.test(timestamp)) return { ok: false, reason: 'MALFORMED_TIMESTAMP' };
  if (!DELIVERY_ID_RE.test(deliveryId)) return { ok: false, reason: 'MALFORMED_DELIVERY_ID' };

  const provided = SIGNATURE_RE.exec(signature.trim());
  if (!provided) return { ok: false, reason: 'MALFORMED_SIGNATURE' };

  const expected = computeSignature({ secret, timestamp, deliveryId, rawBody });
  const a = Buffer.from(provided[1], 'hex');
  const b = Buffer.from(expected.slice('sha256='.length), 'hex');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { ok: false, reason: 'INVALID_SIGNATURE' };
  }

  const ageSeconds = nowMs / 1000 - Number(timestamp);
  if (Math.abs(ageSeconds) > SIGNATURE_TOLERANCE_SECONDS) {
    return { ok: false, reason: 'TIMESTAMP_OUT_OF_TOLERANCE' };
  }

  return { ok: true, deliveryId, signedAt: new Date(Number(timestamp) * 1000) };
}

module.exports = {
  computeSignature,
  verifyWebhookSignature,
  SIGNATURE_TOLERANCE_SECONDS,
  DELIVERY_ID_RE,
};
