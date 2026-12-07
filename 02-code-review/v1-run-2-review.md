I reviewed branch `v1-run-2` against `origin/main`. No CLAUDE.md exists anywhere in the project, so none of the findings are convention issues. I read the Express 5 and Mongoose source in `node_modules` to confirm the `app.listen` finding and the 500-error finding. The recorded probes in `recordings/v1-run-2/probes.txt` confirm the first two findings.

9 findings (6 🔴 Important, 3 🟡 Nit):

1. 🔴 Important `src/routes/claims.js:13`: Anyone who can reach the API can approve a claim, which creates a payout, and the system records whatever adjuster name they typed. The decider comes straight from `adjusterId` in the request body (validation.js:43). No authentication or authorization check happens before `decideClaim` writes `decision.actorId` and `Payout.approvedBy`. Fix: take the adjuster identity from an authenticated principal (session or JWT) and check that this person may decide claims; do not trust a client-supplied `adjusterId`.

   Failure scenario: An unauthenticated caller sends POST /claims/<id>/decision with {"decision":"APPROVED","adjusterId":"anyone-at-all"}. The response is HTTP 200, the claim is APPROVED and a PENDING payout is created with approvedBy="anyone-at-all". The recorded probe [3] shows exactly this.

2. 🔴 Important `src/services/claimDecisions.js:79`: A high fraud score that arrives after an adjuster has approved a claim is thrown away: the payout stays PENDING and nothing records the score. When `findOneAndUpdate` misses because the claim is no longer PENDING, `applyFraudScore` only reads the claim and returns NONE/CLAIM_NOT_PENDING. Scores below 0.8 are never stored either. Fix: always save the fraud score on the claim, and for an APPROVED claim whose payout is still PENDING, put the payout on hold or flag it for review instead of dropping the signal.

   Failure scenario: A claim for 48,000,000 paise is approved by "asha", then a signed webhook arrives with score 0.91. The response is 200 {action:"NONE"}, the payout remains PENDING and will be paid, and the 0.91 score is saved nowhere in the database (probe [1]).

3. 🔴 Important `src/server.js:19`: The server can print 'listening' when it failed to start, and then keep running without serving anything. In Express 5, `app.listen` sends server 'error' events to the callback (`server.once('error', done)`), but this callback ignores its error argument. The open Mongoose connection keeps the process alive. Fix: use `app.listen(port, (err) => { if (err) { console.error(err); process.exit(1); } ... })`.

   Failure scenario: Start the service with PORT=3000 while another process holds port 3000. The log says 'claims-decision-service listening on :3000', the process stays up, health checks on the process pass, and every request fails.

4. 🔴 Important `src/app.js:43`: Bad request bodies other than malformed JSON or oversized bodies come back as 500 Internal Server Error and are logged as server faults. The error handler only maps `entity.parse.failed` and `entity.too.large`. body-parser also raises `charset.unsupported` and `encoding.unsupported` (status 415), and `request.aborted` and `request.size.invalid` (status 400). Fix: for errors with `err.expose` and a 4xx `err.status`, return that status with a generic client-error body.

   Failure scenario: POST /claims/<id>/decision with `Content-Type: application/json; charset=latin9` or `Content-Encoding: br` returns 500 INTERNAL_ERROR and logs an error, where it should return 415.

5. 🔴 Important `src/services/claimDecisions.js:45`: Approving a PENDING claim that already has a payout record returns a 500 instead of a clear 409 conflict. `Payout.create` hits the unique `claimId` index (E11000), the transaction aborts, and the raw MongoError reaches the generic 500 handler. Fix: catch error code 11000 from `Payout.create` and turn it into `conflict(...)`, or check for an existing payout first.

   Failure scenario: A claim is reset to PENDING by a data fix or import while its old payout still exists, then an adjuster approves it. The response is 500 INTERNAL_ERROR with a logged stack trace, not a 409.

6. 🔴 Important `src/models/Claim.js:37`: A claim created without a currency is silently treated as USD. `currency` has `default: 'USD'`, so the `required` check never fails, and `decideClaim` copies that currency onto the payout. For a non-USD claim the amount in minor units is then paid in the wrong currency. Fix: remove the default so a missing currency fails validation, or validate it against an allowed list.

   Failure scenario: An INR claim inserted as {amount: 48000000} with no currency is stored as USD. Approval creates a payout of 48,000,000 USD cents ($480,000) instead of ₹480,000.

7. 🟡 Nit `src/webhookSignature.js:22`: The webhook endpoint answers unsigned requests with parse and size errors, and returns misleading 401s for valid signed requests with an unexpected content type. Signature checking runs after `express.json` has parsed the body, so unauthenticated junk gets a 400 or 413 instead of a 401. `req.rawBody` is set only for JSON content types, so a correctly signed body sent as text/plain gets 'Missing webhook signature'. Uppercase hex signatures are also rejected. Fix: read the raw body for this route before parsing JSON (e.g. `express.raw`), verify the signature first, then parse; compare the hex case-insensitively.

   Failure scenario: An unsigned request with malformed JSON returns 400 'Malformed JSON body' instead of 401. A correctly signed payload sent with Content-Type text/plain returns 401 'Missing webhook signature' even though the header is present.

8. 🟡 Nit `src/validation.js:38`: Some valid adjuster ids are rejected as too long. The 128-character limit is checked on the untrimmed `adjusterId`, but the value saved is the trimmed one. Fix: trim first, then check that the result is non-empty and at most 128 characters.

   Failure scenario: adjusterId = 130 spaces + "bob" gets 400 'at most 128 characters', even though the value that would be stored is "bob".

9. 🟡 Nit `src/models/Payout.js:10`: `Payout.amount` does not enforce the integer minor-units rule that `Claim.amount` enforces, so the 'no floating-point money' guarantee is missing on the record that is actually paid. Fix: add the same `Number.isInteger` validator used in Claim.js.

   Failure scenario: Any code path or script that creates a Payout with amount 1250.5 succeeds, and a fractional-cent payout is stored.
