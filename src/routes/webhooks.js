'use strict';

const express = require('express');
const { validateFraudScoreBody } = require('../validation');
const { applyFraudScore } = require('../services/claimDecisions');
const { requireWebhookSignature } = require('../webhookSignature');
const { claimToJson } = require('../serializers');

function webhooksRouter({ fraudWebhookSecret }) {
  const router = express.Router();

  router.post('/fraud-score', requireWebhookSignature(fraudWebhookSecret), async (req, res) => {
    const { claimId, score } = validateFraudScoreBody(req.body);

    const result = await applyFraudScore({ claimId, score });

    res.status(200).json({
      action: result.action,
      ...(result.reason && { reason: result.reason }),
      claim: claimToJson(result.claim),
    });
  });

  return router;
}

module.exports = { webhooksRouter };
