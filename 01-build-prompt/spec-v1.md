Build a claims decision service for our insurance claims app.

- Node.js and Express, MongoDB through Mongoose.
- Endpoint POST /claims/:id/decision taking { decision: "APPROVED" | "REJECTED", adjusterId }.
- Only claims in PENDING status can be decided.
- When a claim is approved, create a payout record for the claim amount.
- Record who decided and when.
- Endpoint POST /webhooks/fraud-score taking { claimId, score }. If the score is 0.8 or higher and the claim is still PENDING, mark it REJECTED with reason FRAUD_SUSPECTED.
- Return 404 for unknown claims and 400 for invalid input.
- Write unit tests for all of this behaviour.
