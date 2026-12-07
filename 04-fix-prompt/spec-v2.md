Build a claims decision service for our insurance claims app.

- Node.js and Express, MongoDB through Mongoose.
- Endpoint POST /claims/:id/decision taking { decision: "APPROVED" | "REJECTED" }.
- Only claims in PENDING status can be decided.
- When a claim is approved, create a payout record for the claim amount.
- Record who decided and when.
- Endpoint POST /webhooks/fraud-score taking { claimId, score }. If the score is 0.8 or higher and the claim is still PENDING, mark it REJECTED with reason FRAUD_SUSPECTED.
- Return 404 for unknown claims and 400 for invalid input.
- Write unit tests for all of this behaviour.

Requirements decided by the business:

- Identity: the adjuster comes from the authenticated user (a signed token in the Authorization header), never from the request body. Only users with the adjuster role can decide claims.
- Fraud webhook security: every webhook request must carry an HMAC-SHA256 signature in X-Signature using FRAUD_WEBHOOK_SECRET, covering a timestamp and a delivery id as well as the body. Unsigned, invalid, older than 5 minutes, or already-seen deliveries get 401.
- Every fraud score is saved on the claim with the time it arrived, whatever the claim's status.
- Late fraud signal: if a score of 0.8 or higher arrives after approval, put the payout ON_HOLD, mark the claim FLAGGED_FOR_REVIEW, and record an alert. Never ignore it silently.
- Money: store amounts as whole paise in amountPaise, with currency "INR". Reject any other currency.
- Retries: decision requests carry an Idempotency-Key header. A retry with the same key returns the original response, not an error.
- One decision per claim: the status change applies only if the claim is still PENDING, and the approval and its payout are saved in one transaction.
- Audit: keep every decision attempt and every fraud signal, applied or refused, in an append-only audit log.
- Startup: the app creates its own indexes before accepting requests, never drops indexes it did not create, and refuses to start if setup fails or required configuration is missing.
