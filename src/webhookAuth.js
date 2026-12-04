const crypto = require('crypto');
const { unauthorized } = require('./errors');

const SIGNATURE_HEADER = 'x-signature';

function sign(rawBody, secret) {
  return 'sha256=' + crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
}

/**
 * Rejects webhook calls whose HMAC-SHA256 signature over the raw body does not
 * match. Without this, anyone who can reach the endpoint could reject claims.
 */
function verifyWebhookSignature(secret) {
  return (req, _res, next) => {
    const provided = req.get(SIGNATURE_HEADER);
    if (!provided || !req.rawBody) return next(unauthorized('Missing webhook signature'));
    const expected = Buffer.from(sign(req.rawBody, secret));
    const given = Buffer.from(provided);
    if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) {
      return next(unauthorized('Invalid webhook signature'));
    }
    next();
  };
}

module.exports = { verifyWebhookSignature, sign, SIGNATURE_HEADER };
