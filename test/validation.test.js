const { parseClaimId, parseDecisionBody, parseFraudScoreBody } = require('../src/validation');

const VALID_ID = '64b7f0c2a1b2c3d4e5f60718';

describe('parseClaimId', () => {
  it('accepts a 24-hex ObjectId', () => {
    expect(parseClaimId(VALID_ID).toHexString()).toBe(VALID_ID);
  });

  it.each(['abc', '123456789012', 'zzzzzzzzzzzzzzzzzzzzzzzz', '', 42, null, undefined])(
    'rejects %p with 400',
    (raw) => {
      expect(() => parseClaimId(raw)).toThrow(expect.objectContaining({ status: 400 }));
    },
  );
});

describe('parseDecisionBody', () => {
  it.each(['APPROVED', 'REJECTED'])('accepts decision %s', (decision) => {
    expect(parseDecisionBody({ decision, adjusterId: 'adj-1' })).toEqual({ decision, adjusterId: 'adj-1' });
  });

  it('trims adjusterId', () => {
    expect(parseDecisionBody({ decision: 'APPROVED', adjusterId: '  adj-1 ' }).adjusterId).toBe('adj-1');
  });

  it.each([
    ['missing body', undefined],
    ['array body', []],
    ['unknown decision', { decision: 'MAYBE', adjusterId: 'a' }],
    ['lowercase decision', { decision: 'approved', adjusterId: 'a' }],
    ['PENDING as decision', { decision: 'PENDING', adjusterId: 'a' }],
    ['missing decision', { adjusterId: 'a' }],
    ['missing adjusterId', { decision: 'APPROVED' }],
    ['blank adjusterId', { decision: 'APPROVED', adjusterId: '   ' }],
    ['numeric adjusterId', { decision: 'APPROVED', adjusterId: 7 }],
    ['object adjusterId', { decision: 'APPROVED', adjusterId: { $ne: null } }],
    ['overlong adjusterId', { decision: 'APPROVED', adjusterId: 'x'.repeat(129) }],
  ])('rejects %s with 400', (_label, body) => {
    expect(() => parseDecisionBody(body)).toThrow(expect.objectContaining({ status: 400 }));
  });
});

describe('parseFraudScoreBody', () => {
  it.each([0, 0.5, 0.8, 1])('accepts score %p', (score) => {
    const out = parseFraudScoreBody({ claimId: VALID_ID, score });
    expect(out.score).toBe(score);
    expect(out.claimId.toHexString()).toBe(VALID_ID);
  });

  it.each([
    ['missing body', null],
    ['bad claimId', { claimId: 'nope', score: 0.9 }],
    ['missing score', { claimId: VALID_ID }],
    ['string score', { claimId: VALID_ID, score: '0.9' }],
    ['negative score', { claimId: VALID_ID, score: -0.1 }],
    ['score above 1', { claimId: VALID_ID, score: 1.5 }],
    ['NaN score', { claimId: VALID_ID, score: NaN }],
  ])('rejects %s with 400', (_label, body) => {
    expect(() => parseFraudScoreBody(body)).toThrow(expect.objectContaining({ status: 400 }));
  });
});
