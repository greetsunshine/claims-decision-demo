'use strict';

const express = require('express');
const { validateFraudScoreBody } = require('../validation');
const { applyFraudScore } = require('../services/claimDecisionService');

const router = express.Router();

router.post('/fraud-score', async (req, res) => {
  const { claimId, score } = validateFraudScoreBody(req.body);
  const { claim, action } = await applyFraudScore({ claimId, score });
  res.status(200).json({ action, claim });
});

module.exports = router;
