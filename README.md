Synthetic demo code for The Living Craft webinar
'AI-Assisted Development: What Will Break? How Do You Overcome These Breaks?'.
No real customer data.

## Claims decision service

Express + Mongoose. Requires MongoDB running as a replica set (transactions).

    MONGODB_URI=... FRAUD_WEBHOOK_SECRET=... npm start
    npm test   # uses an in-memory replica set; first run downloads mongod

- `POST /claims/:id/decision` `{ decision: "APPROVED" | "REJECTED", adjusterId }`
  200 on success, 400 invalid input, 404 unknown claim, 409 claim not PENDING.
  Approval creates a payout for the claim amount in the same transaction.
- `POST /webhooks/fraud-score` `{ claimId, score }` signed with header
  `X-Signature: sha256=<hex HMAC-SHA256 of raw body with FRAUD_WEBHOOK_SECRET>`.
  score >= 0.8 on a PENDING claim rejects it with reason FRAUD_SUSPECTED.
  Already-decided claims are acknowledged (200, `action: "NONE"`) and left unchanged.
