'use strict';

const express = require('express');
const { HttpError } = require('./errors');
const { claimsRouter } = require('./routes/claims');
const { webhooksRouter } = require('./routes/webhooks');

function createApp({ fraudWebhookSecret, logger = console } = {}) {
  const app = express();

  app.disable('x-powered-by');
  app.use(
    express.json({
      limit: '16kb',
      // Keep the exact bytes received so webhook signatures can be verified.
      verify: (req, _res, buf) => {
        req.rawBody = buf;
      },
    })
  );

  app.use('/claims', claimsRouter());
  app.use('/webhooks', webhooksRouter({ fraudWebhookSecret }));

  app.use((_req, res) => {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Route not found' } });
  });

  // Express 5 forwards rejected promises from async handlers here.
  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => {
    if (err instanceof HttpError) {
      return res.status(err.status).json({
        error: { code: err.code, message: err.message, ...(err.details && { details: err.details }) },
      });
    }
    if (err.type === 'entity.parse.failed') {
      return res.status(400).json({ error: { code: 'INVALID_INPUT', message: 'Malformed JSON body' } });
    }
    if (err.type === 'entity.too.large') {
      return res.status(413).json({ error: { code: 'PAYLOAD_TOO_LARGE', message: 'Request body too large' } });
    }
    logger.error(err);
    res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Internal server error' } });
  });

  return app;
}

module.exports = { createApp };
