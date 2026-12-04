'use strict';

const crypto = require('crypto');
const { unauthorized } = require('./errors');

const SIGNATURE_HEADER = 'x-signature';

function sign(rawBody, secret) {
  return 'sha256=' + crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
}

/**
 * Express middleware: rejects requests whose X-Signature header is not the
 * HMAC-SHA256 of the raw request body under the shared secret. Without this,
 * anyone who can reach the endpoint could reject any pending claim.
 */
function requireWebhookSignature(secret) {
  if (!secret) throw new Error('A webhook secret is required');

  return (req, _res, next) => {
    const provided = req.get(SIGNATURE_HEADER);
    if (!provided || !req.rawBody) return next(unauthorized('Missing webhook signature'));

    const expected = Buffer.from(sign(req.rawBody, secret));
    const actual = Buffer.from(provided);
    if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) {
      return next(unauthorized('Invalid webhook signature'));
    }
    next();
  };
}

module.exports = { requireWebhookSignature, sign, SIGNATURE_HEADER };
