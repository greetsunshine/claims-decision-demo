Synthetic demo code for The Living Craft webinar
'AI-Assisted Development: What Will Break? How Do You Overcome These Breaks?'.
No real customer data.

# Claims decision service

Express + Mongoose service that lets adjusters approve or reject insurance claims
and takes fraud scores from a signed webhook.

## Run

```sh
npm install
MONGODB_URI='mongodb://localhost:27017/claims?replicaSet=rs0' \
AUTH_JWT_SECRET='<32+ chars>' \
FRAUD_WEBHOOK_SECRET='<32+ different chars>' \
npm start

npm test   # starts an in-memory MongoDB replica set; no external services needed
```

| Variable | Required | Notes |
|---|---|---|
| `MONGODB_URI` | yes | Must be a replica set or sharded cluster; decisions use transactions. |
| `AUTH_JWT_SECRET` | yes | HS256 key for adjuster tokens, at least 32 characters. |
| `FRAUD_WEBHOOK_SECRET` | yes | HMAC key for the fraud webhook, at least 32 characters, different from the JWT key. |
| `PORT` | no | Defaults to 3000. |

The service will not start if any required variable is missing, if MongoDB can't run
transactions, or if its collections and indexes can't be created. Startup only ever
*adds* indexes; each one is named `cds_*`. It does not call `syncIndexes` and drops
nothing. If an index we need conflicts with an existing one, startup fails and the
existing index stays as it is.

## `POST /claims/:id/decision`

```
Authorization: Bearer <JWT>        HS256, needs exp, sub = user id, roles includes "adjuster"
Idempotency-Key: <1-255 chars>     required
{ "decision": "APPROVED" | "REJECTED" }
```

The adjuster's identity comes only from the token. A body with any field other than
`decision` gets a 400.

| Status | When |
|---|---|
| 200 | Decided. The response holds `{ claim, payout }`; `payout` is `null` for a rejection. |
| 400 | Malformed id, body or Idempotency-Key. |
| 401 / 403 | No valid token / not an adjuster. |
| 404 | Claim not found. |
| 409 | Claim is not `PENDING`. |
| 413 | Body larger than 8 KB. |
| 422 | Idempotency-Key reused for a different request, or claim amount is not whole paise in INR. |

A retry with the same key, from the same user, gets the original status and body back
with `Idempotent-Replayed: true`. Keys are kept for 24 hours. The idempotency lookup,
the `PENDING` compare-and-set, the payout insert, the stored response and the audit
entry all commit in one transaction. A crash part-way through leaves no trace, so the
same key can be safely retried.

## `POST /webhooks/fraud-score`

```
X-Timestamp:   <unix seconds>
X-Delivery-Id: <1-128 chars of A-Z a-z 0-9 _ : ->
X-Signature:   sha256=<hex HMAC-SHA256(FRAUD_WEBHOOK_SECRET, "<timestamp>.<deliveryId>.<raw body>")>
{ "claimId": "<24-hex id>", "score": <0..1> }
```

Requests that are unsigned, wrongly signed, more than 5 minutes off the server's clock
(either way) or a repeat of a delivery id already processed get 401. Every accepted
score is appended to `claim.fraudScores` with `receivedAt`. What happens next depends
on the claim:

| Claim status | Score ≥ 0.8 | Score < 0.8 |
|---|---|---|
| `PENDING` | → `REJECTED`, reason `FRAUD_SUSPECTED` | score saved |
| `APPROVED` | payout → `ON_HOLD`, claim → `FLAGGED_FOR_REVIEW`, `LATE_FRAUD_SIGNAL` alert | score saved |
| `FLAGGED_FOR_REVIEW` | another alert, payout stays on hold | score saved |
| `REJECTED` | score saved | score saved |

The delivery id is recorded in the same transaction as the processing. A delivery that
fails with a 5xx can be retried; one that got a final answer cannot be replayed.

## Audit log

The `audit_log` collection gets one entry for every decision attempt and every fraud
signal: applied, refused (with the reason and HTTP status) or idempotently replayed.
For applied changes, the entry is written in the same transaction as the change. The
Mongoose model refuses updates and deletes. In production, also give the app's
database user only `insert` and `find` on `audit_log`, because raw driver access
bypasses Mongoose.
