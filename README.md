Synthetic demo code for The Living Craft webinar
'AI-Assisted Development: What Will Break? How Do You Overcome These Breaks?'.
No real customer data.

## Claims decision service

Express + Mongoose service for adjuster decisions and fraud-score webhooks.

```
npm install
MONGODB_URI="mongodb://host:27017/claims?replicaSet=rs0" npm start
npm test
```

MongoDB must run as a **replica set**: an approval changes the claim and creates the payout in one transaction.

### Endpoints

`POST /claims/:id/decision` with `{ "decision": "APPROVED" | "REJECTED", "adjusterId": "..." }`

| Result | Status |
| --- | --- |
| Claim decided (`payout` is set when approved) | 200 |
| Malformed id or body | 400 |
| Unknown claim | 404 |
| Claim is not `PENDING` | 409 |

`POST /webhooks/fraud-score` with `{ "claimId": "...", "score": 0..1 }`

- `score >= 0.8` and the claim is `PENDING`: the claim becomes `REJECTED` with `rejectionReason: FRAUD_SUSPECTED`. The response has `action: "REJECTED"`.
- Otherwise nothing changes and the response has `action: "NONE"` (200).
- 400 for invalid input, 404 for an unknown claim.

Each decision records `decidedBy` (the adjuster id, or `system:fraud-score-webhook`) and `decidedAt`.

### Concurrency guarantees

- A claim leaves `PENDING` only through an update whose filter includes `status: PENDING`. When decisions race, including an adjuster racing the fraud webhook, exactly one of them wins.
- An approval and its payout are written together or not at all.
- `payouts.claimId` has a unique index, so a claim can never have two payouts.
