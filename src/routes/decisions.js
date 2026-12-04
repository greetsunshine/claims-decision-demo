'use strict';

const express = require('express');
const { authenticateBearer, isAdjuster } = require('../auth');
const { recordAudit, actorFromUser, clip } = require('../audit');
const { decideClaim } = require('../services/decisionService');
const {
  isValidObjectId,
  parseJsonBody,
  validateDecisionBody,
  validateIdempotencyKey,
} = require('../validation');
const { errorBody } = require('../errors');

const BODY_LIMIT = '8kb';

function decisionsRouter(config) {
  const router = express.Router();

  router.post(
    '/claims/:id/decision',
    express.raw({ type: () => true, limit: BODY_LIMIT }),
    async (req, res) => {
      const claimId = req.params.id;
      const idempotencyHeader = req.get('idempotency-key');

      const refuse = async (status, code, message, { user, details } = {}) => {
        await recordAudit({
          kind: 'DECISION_ATTEMPT',
          outcome: 'REFUSED',
          reason: code,
          httpStatus: status,
          claimId,
          actor: actorFromUser(user),
          details: { idempotencyKey: clip(idempotencyHeader), ...details },
        });
        if (status === 401) res.set('WWW-Authenticate', 'Bearer');
        return res.status(status).json(errorBody(code, message));
      };

      // 1. Who is asking? Identity comes from the signed token only.
      const auth = authenticateBearer(req.get('authorization'), config.authJwtSecret);
      if (!auth.ok) return refuse(401, auth.code, auth.message);
      const { user } = auth;
      if (!isAdjuster(user)) {
        return refuse(403, 'FORBIDDEN', 'Only adjusters can decide claims', { user });
      }

      // 2. Is the request well-formed?
      if (!isValidObjectId(claimId)) {
        return refuse(400, 'INVALID_INPUT', 'Claim id is not a valid id', { user });
      }
      const key = validateIdempotencyKey(idempotencyHeader);
      if (!key.ok) return refuse(400, 'INVALID_INPUT', key.message, { user });
      const parsed = parseJsonBody(req.body);
      if (!parsed.ok) return refuse(400, 'INVALID_INPUT', parsed.message, { user });
      const body = validateDecisionBody(parsed.value);
      if (!body.ok) return refuse(400, 'INVALID_INPUT', body.message, { user });

      // 3. Decide (or replay the original answer for a retried key).
      const result = await decideClaim({
        claimId,
        decision: body.value.decision,
        user,
        idempotencyKey: key.value,
      });
      if (result.replayed) res.set('Idempotent-Replayed', 'true');
      return res.status(result.statusCode).json(result.body);
    },
  );

  // Body-parser failures (oversized or unreadable bodies) are decision attempts too.
  // eslint-disable-next-line no-unused-vars
  router.use('/claims/:id/decision', async (err, req, res, next) => {
    const status = err.status === 413 ? 413 : err.status && err.status < 500 ? 400 : 500;
    const code = status === 413 ? 'PAYLOAD_TOO_LARGE' : status === 400 ? 'INVALID_INPUT' : 'INTERNAL_ERROR';
    if (status === 500) console.error('decision request failed', err);
    const auth = authenticateBearer(req.get('authorization'), config.authJwtSecret);
    try {
      await recordAudit({
        kind: 'DECISION_ATTEMPT',
        outcome: 'REFUSED',
        reason: code,
        httpStatus: status,
        claimId: req.params.id,
        actor: actorFromUser(auth.ok ? auth.user : undefined),
        details: { idempotencyKey: clip(req.get('idempotency-key')) },
      });
    } catch (auditErr) {
      console.error('could not audit failed decision attempt', auditErr);
    }
    const message = status === 500 ? 'Something went wrong; it is safe to retry with the same Idempotency-Key' : err.message;
    res.status(status).json(errorBody(code, message));
  });

  return router;
}

module.exports = { decisionsRouter };
