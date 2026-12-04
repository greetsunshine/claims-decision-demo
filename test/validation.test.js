'use strict';

// Pure unit tests: no database, no HTTP.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { validateClaimId, validateDecisionBody, validateFraudScoreBody } = require('../src/validation');
const { requireWebhookSignature, sign } = require('../src/webhookSignature');
const { HttpError } = require('../src/errors');

const ID = '65a1b2c3d4e5f60718293a4b';

const throws400 = (fn) => assert.throws(fn, (err) => err instanceof HttpError && err.status === 400);

describe('validateClaimId', () => {
  it('accepts a 24-character hex id', () => {
    assert.equal(validateClaimId(ID), ID);
  });

  it('rejects anything else', () => {
    for (const id of [undefined, '', 'abc', 'aaaaaaaaaaaa', `${ID}0`, 'zzzzzzzzzzzzzzzzzzzzzzzz']) {
      throws400(() => validateClaimId(id));
    }
  });
});

describe('validateDecisionBody', () => {
  it('accepts APPROVED and REJECTED and trims adjusterId', () => {
    assert.deepEqual(validateDecisionBody({ decision: 'APPROVED', adjusterId: ' a ' }), {
      decision: 'APPROVED',
      adjusterId: 'a',
    });
    assert.deepEqual(validateDecisionBody({ decision: 'REJECTED', adjusterId: 'b' }), {
      decision: 'REJECTED',
      adjusterId: 'b',
    });
  });

  it('ignores unknown extra fields rather than passing them through', () => {
    const result = validateDecisionBody({ decision: 'APPROVED', adjusterId: 'a', status: 'APPROVED', amount: 0 });
    assert.deepEqual(Object.keys(result).sort(), ['adjusterId', 'decision']);
  });

  it('rejects non-object bodies', () => {
    for (const body of [undefined, null, 'APPROVED', 42, []]) throws400(() => validateDecisionBody(body));
  });
});

describe('validateFraudScoreBody', () => {
  it('accepts scores from 0 to 1 inclusive', () => {
    for (const score of [0, 0.5, 0.8, 1]) {
      assert.deepEqual(validateFraudScoreBody({ claimId: ID, score }), { claimId: ID, score });
    }
  });

  it('rejects non-finite and out-of-range scores', () => {
    for (const score of [NaN, Infinity, -Infinity, -0.01, 1.0001, '0.9', null, undefined, true]) {
      throws400(() => validateFraudScoreBody({ claimId: ID, score }));
    }
  });
});

describe('requireWebhookSignature', () => {
  const run = (middleware, req) => {
    let passed;
    middleware({ get: (h) => req.headers[h.toLowerCase()], rawBody: req.rawBody }, null, (err) => (passed = err));
    return passed;
  };

  it('refuses to be configured without a secret', () => {
    assert.throws(() => requireWebhookSignature(''), /secret is required/);
    assert.throws(() => requireWebhookSignature(undefined), /secret is required/);
  });

  it('passes a correctly signed body', () => {
    const body = Buffer.from('{"a":1}');
    const err = run(requireWebhookSignature('s'), { headers: { 'x-signature': sign(body, 's') }, rawBody: body });
    assert.equal(err, undefined);
  });

  it('fails with 401 for missing, wrong-length and wrong signatures', () => {
    const body = Buffer.from('{"a":1}');
    const mw = requireWebhookSignature('s');
    for (const signature of [undefined, 'sha256=00', sign(body, 'other')]) {
      const err = run(mw, { headers: { 'x-signature': signature }, rawBody: body });
      assert.equal(err.status, 401);
    }
  });
});
