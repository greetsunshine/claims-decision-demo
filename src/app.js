'use strict';

const express = require('express');
const { decisionsRouter } = require('./routes/decisions');
const { webhooksRouter } = require('./routes/webhooks');
const { errorBody } = require('./errors');

function createApp({ config }) {
  const app = express();
  app.disable('x-powered-by');

  app.use(decisionsRouter(config));
  app.use(webhooksRouter(config));

  app.use((req, res) => {
    res.status(404).json(errorBody('NOT_FOUND', 'No such endpoint'));
  });

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    console.error('unhandled error', err);
    res.status(500).json(errorBody('INTERNAL_ERROR', 'Something went wrong'));
  });

  return app;
}

module.exports = { createApp };
