'use strict';

const { once } = require('node:events');
const mongoose = require('mongoose');
const { loadConfig } = require('./config');
const { connect, prepareDatabase } = require('./db');
const { createApp } = require('./app');

/**
 * Startup order matters: configuration, then database connection, then
 * collections and indexes, and only then do we accept requests. Any
 * failure along the way rejects, and the process exits non-zero.
 */
async function start(env = process.env) {
  const config = loadConfig(env);
  await connect(config.mongoUri);
  try {
    const indexes = await prepareDatabase();
    const app = createApp({ config });
    const server = app.listen(config.port);
    await once(server, 'listening');
    return { server, config, indexes };
  } catch (err) {
    await mongoose.disconnect().catch(() => {});
    throw err;
  }
}

if (require.main === module) {
  start()
    .then(({ server, indexes }) => {
      const { port } = server.address();
      console.log(`claims-decision-service ready on port ${port} (${indexes.length} indexes ensured)`);
      const shutdown = () => {
        server.close(() => mongoose.disconnect().finally(() => process.exit(0)));
      };
      process.on('SIGTERM', shutdown);
      process.on('SIGINT', shutdown);
    })
    .catch(async (err) => {
      console.error(`Refusing to start: ${err.message}`);
      await mongoose.disconnect().catch(() => {});
      process.exit(1);
    });
}

module.exports = { start };
