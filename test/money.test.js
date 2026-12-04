'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Claim } = require('../src/models/Claim');
const { Payout } = require('../src/models/Payout');
const mongoose = require('mongoose');

test('claims store whole paise in INR', async () => {
  await new Claim({ amountPaise: 100, currency: 'INR' }).validate();
});

test('claims reject any currency other than INR', async () => {
  await assert.rejects(new Claim({ amountPaise: 100, currency: 'USD' }).validate(), /currency must be INR/);
});

test('claims reject fractional, zero, negative and unsafe amounts', async () => {
  for (const amountPaise of [100.5, 0, -1, Number.MAX_SAFE_INTEGER + 1, Number.NaN]) {
    await assert.rejects(new Claim({ amountPaise, currency: 'INR' }).validate(), undefined, String(amountPaise));
  }
});

test('payouts reject any currency other than INR', async () => {
  const payout = new Payout({
    claimId: new mongoose.Types.ObjectId(),
    amountPaise: 100,
    currency: 'EUR',
    approvedBy: { userId: 'u' },
  });
  await assert.rejects(payout.validate(), /currency must be INR/);
});
