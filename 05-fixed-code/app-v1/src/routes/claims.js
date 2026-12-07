const express = require('express');
const { parseClaimId, parseDecisionBody } = require('../validation');
const { decideClaim } = require('../claimService');

const router = express.Router();

router.post('/:id/decision', async (req, res) => {
  const claimId = parseClaimId(req.params.id);
  const input = parseDecisionBody(req.body);
  const { claim, payout } = await decideClaim(claimId, input);
  res.status(200).json({ claim, payout });
});

module.exports = router;
