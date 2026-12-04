'use strict';

const express = require('express');
const { validateClaimId, validateDecisionBody } = require('../validation');
const { decideClaim } = require('../services/claimDecisions');
const { claimToJson, payoutToJson } = require('../serializers');

function claimsRouter() {
  const router = express.Router();

  router.post('/:id/decision', async (req, res) => {
    const claimId = validateClaimId(req.params.id);
    const { decision, adjusterId } = validateDecisionBody(req.body);

    const { claim, payout } = await decideClaim({ claimId, decision, adjusterId });

    res.status(200).json({ claim: claimToJson(claim), payout: payoutToJson(payout) });
  });

  return router;
}

module.exports = { claimsRouter };
