'use strict';

const crypto = require('node:crypto');
const express = require('express');
const { verifyWebhookSignature } = require('../webhookSignature');
const { processFraudSignal, WEBHOOK_SOURCE } = require('../services/fraudSignalService');
const { recordAudit, clip } = require('../audit');
const { errorBody } = require('../errors');

const BODY_LIMIT = '8kb';

function webhooksRouter(config) {
  const router = express.Router();

  router.post(
    '/webhooks/fraud-score',
    // Raw bytes: the signature covers the body exactly as sent.
    express.raw({ type: () => true, limit: BODY_LIMIT }),
    async (req, res) => {
      const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      const verified = verifyWebhookSignature({
        headers: req.headers,
        rawBody,
        secret: config.fraudWebhookSecret,
      });

      if (!verified.ok) {
        // The body is unauthenticated, so record only a hash of it, never its claims.
        await recordAudit({
          kind: 'FRAUD_SIGNAL',
          outcome: 'REFUSED',
          reason: verified.reason,
          httpStatus: 401,
          actor: { type: 'WEBHOOK', userId: WEBHOOK_SOURCE },
          details: {
            deliveryId: clip(req.get('x-delivery-id')),
            bodySha256: crypto.createHash('sha256').update(rawBody).digest('hex'),
          },
        });
        return res.status(401).json(errorBody('UNAUTHORIZED', 'Webhook delivery rejected'));
      }

      const result = await processFraudSignal({
        deliveryId: verified.deliveryId,
        signedAt: verified.signedAt,
        rawBody,
      });
      return res.status(result.statusCode).json(result.body);
    },
  );

  // eslint-disable-next-line no-unused-vars
  router.use('/webhooks/fraud-score', async (err, req, res, next) => {
    const status = err.status === 413 ? 413 : err.status && err.status < 500 ? 400 : 500;
    const code = status === 413 ? 'PAYLOAD_TOO_LARGE' : status === 400 ? 'INVALID_INPUT' : 'INTERNAL_ERROR';
    if (status === 500) console.error('fraud webhook failed', err);
    try {
      await recordAudit({
        kind: 'FRAUD_SIGNAL',
        outcome: 'REFUSED',
        reason: code,
        httpStatus: status,
        actor: { type: 'WEBHOOK', userId: WEBHOOK_SOURCE },
        details: { deliveryId: clip(req.get('x-delivery-id')) },
      });
    } catch (auditErr) {
      console.error('could not audit failed fraud signal', auditErr);
    }
    res.status(status).json(errorBody(code, status === 500 ? 'Something went wrong; retry the delivery' : err.message));
  });

  return router;
}

module.exports = { webhooksRouter };
