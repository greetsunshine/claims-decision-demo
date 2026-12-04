Synthetic demo code for The Living Craft webinar
'AI-Assisted Development: What Will Break? How Do You Overcome These Breaks?'.
No real customer data.

# Claims decision service

Node.js + Express 5 + Mongoose.

## Endpoints

### `POST /claims/:id/decision`

Body: `{ "decision": "APPROVED" | "REJECTED", "adjusterId": "<string>" }`

| Result | Status |
|---|---|
| Claim was PENDING and is now decided | 200 `{ claim, payout }` (`payout` is `null` for rejections) |
| Malformed id or body | 400 |
| No such claim | 404 |
| Claim is not PENDING (already decided) | 409 |

On approval, the status change and a payout record for the claim amount are written in **one transaction**:
an approved claim never exists without its payout. `Payout.claimId` is also unique, so a claim can only ever be
paid out once. The claim records `decision.actorId`, `decision.actorType` and `decision.decidedAt`.

### `POST /webhooks/fraud-score`

Body: `{ "claimId": "<id>", "score": <number 0..1> }`. Requires header
`X-Signature: sha256=<hex HMAC-SHA256 of the raw body using FRAUD_WEBHOOK_SECRET>`.

- `score >= 0.8` and claim PENDING → claim becomes `REJECTED`, `rejectionReason: FRAUD_SUSPECTED`,
  decision recorded as `SYSTEM / fraud-score-webhook` with the score. Response `200 { action: "REJECTED" }`.
- Otherwise → `200 { action: "NONE", reason: "BELOW_THRESHOLD" | "CLAIM_NOT_PENDING" }`. Redelivery is safe.
- 400 invalid payload, 401 bad/missing signature, 404 unknown claim.

## Data notes

- `Claim.amount` is an integer in minor units (cents).
- Every state change is conditional on `status: PENDING`, so concurrent decisions, or a decision racing the
  fraud webhook, cannot both win.

## Running

MongoDB must be a **replica set** (transactions need one; Atlas always is).

```sh
npm install
MONGODB_URI=mongodb://localhost:27017/claims?replicaSet=rs0 FRAUD_WEBHOOK_SECRET=... npm start
npm test   # uses an in-memory MongoDB replica set; no external DB needed
```
