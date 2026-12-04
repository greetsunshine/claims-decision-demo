'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const {
  validateClaimId,
  validateDecisionBody,
  validateFraudScoreBody,
} = require('../src/validation');

const VALID_ID = '65a1b2c3d4e5f60718293a4b';

function assertInvalid(fn) {
  assert.throws(fn, (err) => err.status === 400 && err.code === 'INVALID_INPUT');
}

describe('validateClaimId', () => {
  it('accepts a 24-character hex ObjectId', () => {
    assert.equal(validateClaimId(VALID_ID), VALID_ID);
    assert.equal(validateClaimId(VALID_ID.toUpperCase()), VALID_ID.toUpperCase());
  });

  for (const bad of ['abc', '123456789012', `${VALID_ID}0`, 'zzzzzzzzzzzzzzzzzzzzzzzz', '', undefined, null, 42]) {
    it(`rejects ${JSON.stringify(bad)}`, () => assertInvalid(() => validateClaimId(bad)));
  }
});

describe('validateDecisionBody', () => {
  it('accepts APPROVED and REJECTED', () => {
    assert.deepEqual(validateDecisionBody({ decision: 'APPROVED', adjusterId: 'adj-1' }), {
      decision: 'APPROVED',
      adjusterId: 'adj-1',
    });
    assert.deepEqual(validateDecisionBody({ decision: 'REJECTED', adjusterId: 'adj-1' }), {
      decision: 'REJECTED',
      adjusterId: 'adj-1',
    });
  });

  it('trims adjusterId', () => {
    assert.equal(validateDecisionBody({ decision: 'APPROVED', adjusterId: '  adj-1 ' }).adjusterId, 'adj-1');
  });

  const invalidBodies = {
    'missing body': undefined,
    'null body': null,
    'array body': [{ decision: 'APPROVED', adjusterId: 'adj-1' }],
    'string body': 'APPROVED',
    'missing decision': { adjusterId: 'adj-1' },
    'lower-case decision': { decision: 'approved', adjusterId: 'adj-1' },
    'PENDING as a decision': { decision: 'PENDING', adjusterId: 'adj-1' },
    'unknown decision': { decision: 'MAYBE', adjusterId: 'adj-1' },
    'missing adjusterId': { decision: 'APPROVED' },
    'empty adjusterId': { decision: 'APPROVED', adjusterId: '' },
    'whitespace adjusterId': { decision: 'APPROVED', adjusterId: '   ' },
    'numeric adjusterId': { decision: 'APPROVED', adjusterId: 7 },
    'object adjusterId': { decision: 'APPROVED', adjusterId: { $ne: null } },
  };
  for (const [name, body] of Object.entries(invalidBodies)) {
    it(`rejects ${name}`, () => assertInvalid(() => validateDecisionBody(body)));
  }
});

describe('validateFraudScoreBody', () => {
  it('accepts scores across the 0..1 range, inclusive', () => {
    for (const score of [0, 0.5, 0.8, 1]) {
      assert.deepEqual(validateFraudScoreBody({ claimId: VALID_ID, score }), { claimId: VALID_ID, score });
    }
  });

  const invalidBodies = {
    'missing body': undefined,
    'array body': [],
    'missing claimId': { score: 0.9 },
    'malformed claimId': { claimId: 'claim-1', score: 0.9 },
    'missing score': { claimId: VALID_ID },
    'string score': { claimId: VALID_ID, score: '0.9' },
    'null score': { claimId: VALID_ID, score: null },
    'negative score': { claimId: VALID_ID, score: -0.1 },
    'score above 1': { claimId: VALID_ID, score: 1.01 },
    'NaN score': { claimId: VALID_ID, score: NaN },
    'Infinity score': { claimId: VALID_ID, score: Infinity },
  };
  for (const [name, body] of Object.entries(invalidBodies)) {
    it(`rejects ${name}`, () => assertInvalid(() => validateFraudScoreBody(body)));
  }
});
