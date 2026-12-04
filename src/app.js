const express = require('express');
const claimsRouter = require('./routes/claims');
const webhooksRouter = require('./routes/webhooks');
const { HttpError } = require('./errors');

function createApp({ webhookSecret } = {}) {
  if (!webhookSecret) throw new Error('webhookSecret is required');

  const app = express();
  app.use(
    express.json({
      limit: '16kb',
      // Keep the exact bytes so webhook signatures can be verified.
      verify: (req, _res, buf) => {
        req.rawBody = buf;
      },
    }),
  );

  app.use('/claims', claimsRouter);
  app.use('/webhooks', webhooksRouter({ webhookSecret }));

  app.use((_req, res) => res.status(404).json({ error: 'Not found' }));

  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => {
    if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Malformed JSON' });
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'Payload too large' });
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  });

  return app;
}

module.exports = { createApp };
