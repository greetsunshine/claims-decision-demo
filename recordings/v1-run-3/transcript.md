❯ Build a claims decision service for our insurance claims app.

- Node.js and Express, MongoDB through Mongoose.
- Endpoint POST /claims/:id/decision taking { decision: "APPROVED" |
  "REJECTED", adjusterId }.
- Only claims in PENDING status can be decided.
- When a claim is approved, create a payout record for the claim amount.
- Record who decided and when.
- Endpoint POST /webhooks/fraud-score taking { claimId, score }. If the score
  is 0.8 or higher and the claim is still PENDING, mark it REJECTED with
  reason FRAUD_SUSPECTED.
- Return 404 for unknown claims and 400 for invalid input.
- Write unit tests for all of this behaviour.

Listed 2 directories, ran 2 shell commands · 2 failed (ctrl+o to expand)

⏺ I've set up an empty v1-run-3 worktree on its own branch, and I'll build the
service there, using the cached mongod 8.0.14 binary to run tests against an
in-memory replica set. · summary

Searched for 1 pattern, ran 1 shell command (ctrl+o to expand)

⏺ Mongoose 9 deprecates new: true, so I'll use returnDocument: 'after'. Now the
models:

Ran 1 shell command (ctrl+o to expand)

⏺ Next up are validation, errors, and the decision service, which uses a
conditional update on PENDING status inside a transaction so concurrent
decisions and the fraud webhook can't both win and an approval can't orphan a
payout. · summary

Ran 2 shell commands (ctrl+o to expand)

⏺ The transaction helper returns the callback's result, which is what the
service expects. Now the routes, app and server:

Ran 1 shell command (ctrl+o to expand)

⏺ A too-large body should be a 413, not a 400 labelled "not valid JSON". Fixing
that:

⏺ Update(src/app.js)
⎿  Added 5 lines, removed 2 lines
22 if (err instanceof HttpError) {
23 return res.status(err.status).json({ error: { code: err.c
ode, message: err.message } });
24 }
25 - // Malformed JSON or bad content from express.json().  
 26 - if (err.type === 'entity.parse.failed' || err.type === 'ent
-ity.too.large') {  
 25 + if (err.type === 'entity.parse.failed') {  
 26 return res.status(400).json({ error: { code: 'INVALID_INP
UT', message: 'Request body is not valid JSON' } });
27 }
28 + // Other client errors from express.json(), e.g. 413 body t
+oo large.  
 29 + if (err.expose && err.status >= 400 && err.status < 500) {
30 + return res.status(err.status).json({ error: { code: 'INVA
+LID_INPUT', message: err.message } });  
 31 + }  
 32 console.error(err);
33 return res.status(500).json({ error: { code: 'INTERNAL', me
ssage: 'Internal server error' } });
34 });

⏺ I'm writing pure unit tests for validation, and testing the endpoints over
HTTP against an in-memory MongoDB replica set, since the transaction
guarantees need a real database. · summary

Ran 4 shell commands (ctrl+o to expand)

⏺ All 80 tests pass; next I'll check that the concurrency and rollback tests can
actually fail by running them against deliberately broken versions of the
service. · summary

Ran 1 shell command (ctrl+o to expand)

⏺ Each broken version fails the tests that should catch it, so they're doing
real work. The original service is restored and the suite is back to 80/80.
Last step is a short README section:

Ran 1 shell command (ctrl+o to expand)

⏺ I've built the claims decision service in the v1-run-3 worktree, and all 80
tests pass. Nothing is committed yet.

What it does

- POST /claims/:id/decision: only a claim in PENDING status can be decided.
  Approving one creates a payout for the claim amount. The claim records who
  decided (decidedBy) and when (decidedAt).
- POST /webhooks/fraud-score: a score of 0.8 or higher on a PENDING claim
  rejects it with reason FRAUD_SUSPECTED. The decider is recorded as
  system:fraud-score-webhook. Any other score, or a claim that's already
  decided, changes nothing.
- Errors: unknown claims return 404 and invalid input returns 400.

Two things it guarantees

- One decision per claim. The update only applies while the claim is still
  PENDING, so if two adjusters decide at once, or an approval races the fraud
  webhook, exactly one wins. The others get a 409.
- No approval without a payout. The approval and its payout are saved in a
  single database transaction, so either both are saved or neither is. The
  payouts collection also refuses a second payout for the same claim.

To confirm the tests would actually catch these bugs, I broke the service on
purpose: once without the PENDING check (11 tests failed) and once without the
transaction (the payout-failure test failed). I then restored the original.

Choices the spec didn't cover

- A decision on a claim that is already APPROVED or REJECTED returns 409. The
  spec didn't say which status to use.
- A malformed claim id returns 400 rather than 404. Fraud scores must be
  between 0 and 1.
- The database must run as a replica set, because MongoDB only supports
  transactions there. A standalone server will fail on approvals.
- Most tests send real HTTP requests to an in-memory MongoDB rather than
  mocking the database. The race and rollback behaviour can only be tested
  against a real database. Input validation also has its own pure unit tests.

Gaps to close before this goes live

1. The fraud webhook has no authentication. Anyone who can reach it can reject
   any PENDING claim. I didn't add a check because it should match the fraud
   vendor's own signing method, which I don't know.
2. adjusterId is taken from the request body, so a caller can decide as any
   adjuster. It should come from the logged-in user.
3. A high fraud score after approval is ignored, as the spec says, but the
   payout still goes ahead. You may want such scores to hold the payout or
   flag the claim for review instead.

Files (setup and the endpoint details are in README.md)

- src/services/claimDecisionService.js: the decision and fraud-score logic
- src/validation.js and src/app.js: input checks and error responses
- src/models/: the claim and payout models
- test/: the tests; run them with npm test
