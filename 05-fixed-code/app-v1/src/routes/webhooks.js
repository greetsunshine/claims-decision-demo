const express = require('express');
const { parseFraudScoreBody } = require('../validation');
const { applyFraudScore } = require('../claimService');
const { verifyWebhookSignature } = require('../webhookAuth');

function webhooksRouter({ webhookSecret }) {
  const router = express.Router();

  router.post('/fraud-score', verifyWebhookSignature(webhookSecret), async (req, res) => {
    const { claimId, score } = parseFraudScoreBody(req.body);
    const { action, claim } = await applyFraudScore(claimId, score);
    res.status(200).json({ action, claim });
  });

  return router;
}

module.exports = webhooksRouter;
