'use strict';

const express = require('express');
const { validateClaimId, validateDecisionBody } = require('../validation');
const { decideClaim } = require('../services/claimDecisionService');

const router = express.Router();

router.post('/:id/decision', async (req, res) => {
  const claimId = validateClaimId(req.params.id);
  const { decision, adjusterId } = validateDecisionBody(req.body);
  const { claim, payout } = await decideClaim({ claimId, decision, adjusterId });
  res.status(200).json({ claim, payout });
});

module.exports = router;
