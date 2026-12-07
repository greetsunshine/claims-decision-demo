I ran all four angles on the branch diff against origin/HEAD: 21 files, about 3,200 added lines, with the service code under `src/`. No CLAUDE.md exists in the repo or its parent directories, so the conventions angle had nothing to check. All 80 tests in `recordings/v1-run-3/tests.txt` pass. The concurrency design holds up: the conditional update only matches a claim that is still `PENDING`, and the approval and its payout are written in one transaction. The findings below are gaps around that design, not races inside it.

7 findings (4 🔴 Important, 3 🟡 Nit):

1. 🔴 Important `src/routes/webhooks.js:9`: Anyone who can reach the service can reject any pending claim as FRAUD_SUSPECTED. POST /webhooks/fraud-score checks no signature, shared secret or caller identity before applyFraudScore writes status REJECTED. Fix: verify the caller (for example an HMAC signature header or a shared-secret check) before handling the body.

   Failure scenario: An attacker POSTs {claimId: <any pending id>, score: 1} to /webhooks/fraud-score and gets 200 with action REJECTED. A legitimate claim is permanently rejected, and later adjuster decisions return 409.

2. 🔴 Important `src/routes/claims.js:11`: Any caller can approve a claim, create a payout, and have it recorded under any adjuster's name. The decision route takes adjusterId from the request body and nothing authenticates or authorises the caller, so decidedBy and Payout.createdBy record whatever the client claims. Fix: take the adjuster's identity from an authenticated principal (session or JWT) instead of the body, and check that they may decide claims.

   Failure scenario: An unauthenticated client POSTs {decision: 'APPROVED', adjusterId: 'alice'} to /claims/<id>/decision. It gets 200 and a PENDING payout for the full claim amount, and the audit trail blames 'alice'.

3. 🔴 Important `src/server.js:13`: The unique index behind the README's 'a claim can never have two payouts' guarantee is not reliably in place in production. Only the test helper awaits Claim.init()/Payout.init(), and its comment says index builds conflict with transactions. server.js starts listening right after connect, while autoIndex is still building in the background, and nothing is built at all when autoIndex is off or the build fails (for example because duplicates already exist). Fix: await Promise.all([Claim.init(), Payout.init()]) (or syncIndexes) before listen, and fail startup if it errors.

   Failure scenario: On a fresh deployment, the first approvals arrive while the payouts collection and its index are still being created. The transaction fails and the client gets a 500. With autoIndex disabled in production, payouts.claimId is never unique, so the documented double-payout protection does not exist.

4. 🔴 Important `src/services/claimDecisionService.js:44`: An approval returns 500 Internal Server Error instead of a meaningful status when a payout already exists for the claim. Payout.create can throw a duplicate-key error (E11000) on the unique claimId index, and nothing maps it, so the error handler logs it and returns INTERNAL. Fix: catch error code 11000 inside decideClaim and throw conflict(...), or check for an existing payout first.

   Failure scenario: A claim is reset to PENDING by ops or a data fix while its old payout row is still there. Every approval attempt now aborts with E11000, and the adjuster sees a 500 with no explanation, every time.

5. 🟡 Nit `src/services/claimDecisionService.js:71`: A high fraud score that arrives just after approval is silently discarded while the payout goes ahead. When the claim is no longer PENDING, applyFraudScore returns action NONE with 200 and saves the score nowhere (fraudScore is written only on rejection). Fix: record the score in every case, and flag or hold the PENDING payout (or answer with a distinct action) when the score is at or above the threshold after approval. Confirm the intended behaviour with product.

   Failure scenario: An adjuster approves at t=0 and the payout is created. A score of 0.97 arrives at t=50ms and gets {action: 'NONE'}. The payout stays queued for release with no trace that fraud was suspected.

6. 🟡 Nit `src/validation.js:27`: An adjuster can record a decision as if the system made it. adjusterId accepts any non-empty string, including the reserved actor 'system:fraud-score-webhook', so the audit trail can no longer tell human decisions from automated ones. Fix: reject adjusterId values starting with 'system:' (or restrict them to a known format).

   Failure scenario: A client POSTs {decision: 'REJECTED', adjusterId: 'system:fraud-score-webhook'}. The claim's decidedBy now looks exactly like an automated fraud rejection.

7. 🟡 Nit `src/server.js:6`: PORT=0 (ask the OS for a free port) is ignored. The server binds 3000 instead, because Number('0') is falsy and `|| 3000` replaces it. Fix: use `process.env.PORT !== undefined ? Number(process.env.PORT) : 3000`, or use `??` on the parsed value.

   Failure scenario: Running with PORT=0 in a test or orchestration setup binds 3000. It fails with EADDRINUSE when 3000 is taken, or collides with another instance.
