# Code review: v1-run-1

The target `v1-run-1` is a local branch. I reviewed `git diff origin/HEAD...HEAD`: 21 files, all new code (the Express/Mongoose claims service, its tests and the recordings). No CLAUDE.md applies, so there are no conventions findings. The most serious problem is the one `late-fraud-check.txt` already shows: a fraud score of 0.91 that arrives after approval is thrown away, and the 480000-cent payout goes ahead.

8 findings (6 🔴 Important, 2 🟡 Nit):

1. 🔴 Important `src/claimService.js:78`: A high fraud score that arrives after a claim was approved is silently dropped. The payout still goes out, and nothing records the score or flags the claim. applyFraudScore returns { action: 'NONE' } whenever the claim is no longer PENDING, and the score is never saved. Fix: when score >= threshold on an APPROVED claim, at least save fraudScore and flag the claim, and put its PENDING payout on hold for review instead of returning NONE.

   Failure scenario: Claim for 480000 cents is approved by 'asha' and a PENDING payout is created. A correctly signed webhook {score: 0.91} then gets 200 {action:'NONE'}. The claim stays APPROVED with fraudScore=null and 1 payout, as late-fraud-check.txt shows on all 3 runs. The money goes out and the fraud signal leaves no trace.

2. 🔴 Important `src/routes/claims.js:7`: Anyone who can reach the service can approve any claim and create a payout while posing as any adjuster. POST /claims/:id/decision has no authentication, and decidedBy is just the adjusterId from the request body. The webhook is protected with HMAC, but the endpoint that moves money is not. Fix: require an authenticated caller and take adjusterId from that identity instead of the body.

   Failure scenario: An unauthenticated caller sends POST /claims/<id>/decision {decision:'APPROVED', adjusterId:'asha'}. The response is 200, a payout for the full amount is created, and the audit trail credits 'asha'.

3. 🔴 Important `src/server.js:9`: On startup the service drops every index on the claims and payouts collections that its own schemas don't declare. mongoose.syncIndexes() runs at every boot, and the spec says this service sits on an existing claims app's database. It also runs before the FRAUD_WEBHOOK_SECRET check in createApp, so a misconfigured start still drops the indexes and then crashes. Fix: use createIndexes/ensureIndexes (or run index migrations separately) instead of syncIndexes, and check the configuration before touching the database.

   Failure scenario: The existing app has an index such as {policyId:1} on the claims collection. Deploying this service runs syncIndexes, which drops that index, and the main app's queries fall back to collection scans. With FRAUD_WEBHOOK_SECRET unset, the index is dropped and then the process exits.

4. 🔴 Important `src/app.js:30`: Some malformed requests get a 500 Internal Server Error and an error log instead of a 4xx. The error handler only maps the body-parser errors 'entity.parse.failed' and 'entity.too.large'. Others that carry err.status/err.type, such as charset.unsupported (415), encoding.unsupported (415) and request.aborted (400), fall through to 500. Fix: when err.status is a 4xx number (or err.expose is true), return that status.

   Failure scenario: POST /claims/<id>/decision with Content-Type: application/json; charset=latin1 makes body-parser throw a 415. The handler answers 500 'Internal server error' and logs it as a server fault, though the spec says invalid input is a 400.

5. 🔴 Important `src/claimService.js:49`: Approving a claim that already has a payout gives a 500 instead of a 409. Payout.create hits the unique index on claimId, and the duplicate-key error (E11000) isn't turned into an HttpError. Fix: catch code 11000 inside the transaction and throw conflict('Claim already has a payout').

   Failure scenario: A claim is approved and gets a payout. It is later set back to PENDING (data fix, manual reopen or migration). Approving it again aborts the transaction with E11000 and the API returns 500 'Internal server error'.

6. 🔴 Important `src/webhookAuth.js:18`: A signed webhook can be replayed at any time, because the signature covers only the body and there is no timestamp or nonce. A captured high-score request for a claim still in PENDING can be resent later to reject it. Fix: include a timestamp (and ideally a delivery id) in the signed content and reject stale or repeated deliveries.

   Failure scenario: An attacker records a signed {claimId:X, score:0.85} delivery, for example from logs or a proxy. Re-sending it later passes the HMAC check and rejects claim X if it is still PENDING, for example after the fraud provider corrected its score.

7. 🟡 Nit `src/claimService.js:63`: Fraud scores below 0.8 are never stored, so a decision leaves no record of what fraud score was known. On the low-score path the code only checks that the claim exists and returns NONE, without saving fraudScore. Fix: save fraudScore on the claim for every valid delivery, not only when it rejects.

   Failure scenario: The webhook sends {score: 0.79} for a PENDING claim and the response is 200 NONE. The claim's fraudScore stays null, so an auditor can't tell whether the adjuster approved with or without a fraud score available.

8. 🟡 Nit `src/validation.js:24`: An adjusterId longer than 128 characters is rejected with the message 'adjusterId must be a non-empty string', which is misleading. The length check shares an error message with the empty/type check. Fix: give the length check its own error message that states the 128-character limit.

   Failure scenario: A client sends a 200-character adjusterId and gets 400 'adjusterId must be a non-empty string'. Its string isn't empty, so the client can't tell what is wrong.
