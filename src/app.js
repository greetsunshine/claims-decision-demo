'use strict';

const express = require('express');
const { HttpError } = require('./errors');
const claimsRouter = require('./routes/claims');
const webhooksRouter = require('./routes/webhooks');

function createApp() {
  const app = express();
  app.use(express.json({ limit: '10kb' }));

  app.use('/claims', claimsRouter);
  app.use('/webhooks', webhooksRouter);

  app.use((req, res) => {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Route not found' } });
  });

  // Express 5 forwards rejected promises from async handlers to this handler.
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err instanceof HttpError) {
      return res.status(err.status).json({ error: { code: err.code, message: err.message } });
    }
    if (err.type === 'entity.parse.failed') {
      return res.status(400).json({ error: { code: 'INVALID_INPUT', message: 'Request body is not valid JSON' } });
    }
    // Other client errors from express.json(), e.g. 413 body too large.
    if (err.expose && err.status >= 400 && err.status < 500) {
      return res.status(err.status).json({ error: { code: 'INVALID_INPUT', message: err.message } });
    }
    console.error(err);
    return res.status(500).json({ error: { code: 'INTERNAL', message: 'Internal server error' } });
  });

  return app;
}

module.exports = { createApp };
