'use strict';

const mongoose = require('mongoose');
const { ALL_MODELS } = require('./models');

class SetupError extends Error {
  constructor(message, cause) {
    super(message, { cause });
    this.name = 'SetupError';
  }
}

async function connect(uri, { serverSelectionTimeoutMS = 10_000 } = {}) {
  mongoose.set('strictQuery', true);
  await mongoose.connect(uri, {
    // Indexes and collections are created explicitly by prepareDatabase(),
    // awaited before the server listens. Nothing runs in the background.
    autoIndex: false,
    autoCreate: false,
    serverSelectionTimeoutMS,
  });
  return mongoose.connection;
}

/** Decisions and fraud signals rely on multi-document transactions. */
async function assertTransactionsSupported(connection = mongoose.connection) {
  const hello = await connection.db.admin().command({ hello: 1 });
  const isReplicaSet = typeof hello.setName === 'string';
  const isMongos = hello.msg === 'isdbgrid';
  if (!isReplicaSet && !isMongos) {
    throw new SetupError(
      'MongoDB deployment does not support transactions: a replica set or sharded cluster is required',
    );
  }
}

/**
 * Creates this service's collections and the indexes declared on its schemas.
 *
 * Uses createIndexes (which only adds) and never syncIndexes (which drops any
 * index not declared in the schema). Indexes someone else created are left
 * untouched. If an index we need conflicts with an existing one (same name or
 * keys, different options), MongoDB refuses and so do we: startup fails rather
 * than silently running without the index or dropping someone else's.
 */
async function ensureCollectionsAndIndexes(models = ALL_MODELS) {
  const created = [];
  for (const model of models) {
    try {
      await model.createCollection();
      await model.createIndexes();
    } catch (err) {
      throw new SetupError(
        `Could not prepare collection "${model.collection.collectionName}": ${err.message}`,
        err,
      );
    }
    for (const [, options] of model.schema.indexes()) created.push(options.name);
  }
  return created;
}

async function prepareDatabase(connection = mongoose.connection) {
  await assertTransactionsSupported(connection);
  return ensureCollectionsAndIndexes();
}

module.exports = { connect, prepareDatabase, assertTransactionsSupported, ensureCollectionsAndIndexes, SetupError };
