'use strict';

const mongoose = require('mongoose');

/**
 * Runs fn(session) inside a transaction with majority read/write concern.
 * The driver retries the whole callback on transient errors such as write
 * conflicts, so fn must derive everything it returns from what it reads
 * inside the transaction.
 */
async function runInTransaction(fn) {
  const session = await mongoose.startSession();
  try {
    let result;
    await session.withTransaction(
      async () => {
        result = await fn(session);
      },
      { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' } },
    );
    return result;
  } finally {
    await session.endSession();
  }
}

function isDuplicateKeyError(err, indexName) {
  if (!err || err.code !== 11000) return false;
  return indexName ? String(err.message).includes(indexName) : true;
}

module.exports = { runInTransaction, isDuplicateKeyError };
