I reviewed `v2-run-1`, but nobody named that target, so check it's the one you meant. The working directory `LivingCraftWebinar2.0` is not a git repository, so `git diff origin/HEAD...HEAD` failed there. Of its nested worktrees, only `v2-run-1` has code commits and no `review.md` yet (`v2-run-2` has no commits beyond the base). Its diff against `origin/HEAD` is 42 files and about 5,500 added lines, mostly under `src/`.

No CLAUDE.md applies, so the conventions check found nothing. The recorded tests and probes in `recordings/v2-run-1/` pass (116 of 116). The transaction, idempotency and signature design looks sound. The findings below are edge cases and operational gaps around it.

10 findings (2 🔴 Important, 8 🟡 Nit):

1. 🔴 Important `src/services/fraudSignalService.js:61`: A real, signed fraud score for a claim the service can't see yet is lost for good. The delivery id is written (line 39) and committed in the same transaction as the 404 CLAIM_NOT_FOUND answer, so when the sender retries the same delivery after the claim exists, it gets 401 DELIVERY_ALREADY_SEEN. Fix: on 404 (and possibly on 400), roll back or skip the WebhookDelivery insert so the sender can retry; or keep the score and apply it when the claim is created.

   Failure scenario: The fraud provider scores claim X at 0.95 before the claim row is visible (replication lag or ordering) and gets 404. It retries the same delivery a minute later and gets 401. The claim stays PENDING with no fraud score, and an adjuster approves it and a payout is scheduled.

2. 🔴 Important `src/routes/decisions.js:28`: Anyone on the network can grow the append-only audit_log without limit. Every unauthenticated or malformed request writes an audit document before it is refused: refuse() here, the webhook 401 path at src/routes/webhooks.js:29, and both router error handlers. The model refuses deletes and production removes delete rights, so the entries can't be cleaned up. Fix: rate-limit or sample the audit writes for refusals before authentication (or log them to a capped collection or log stream), and keep full audit for authenticated attempts.

   Failure scenario: An attacker sends millions of POST /webhooks/fraud-score requests with no headers, or POST /claims/<x>/decision with no token. Each one inserts an audit_log document with a body hash or clipped fields. Storage and write load grow without bound, and decision transactions slow down or fail.

3. 🟡 Nit `src/routes/decisions.js:35`: If the audit write in refuse() fails, a plain 401/403/400 comes back as 500 and the audit trail records the wrong reason. refuse() awaits recordAudit before it responds, so the error goes to the router error handler. That handler writes a second entry, INTERNAL_ERROR/500, in place of the real refusal, and tells the client it is safe to retry. Fix: catch the audit failure inside refuse() and still send the original status, or record the original code and status in the handler.

   Failure scenario: A brief MongoDB write failure while an expired token arrives: the client gets 500 'safe to retry' instead of 401 TOKEN_EXPIRED. If the handler's write then succeeds, audit_log holds INTERNAL_ERROR/500 for what was a token failure.

4. 🟡 Nit `src/services/decisionService.js:143`: Approving a PENDING claim that already has a payout row returns 500 every time, with a message saying it is safe to retry. Payout.create hits the unique cds_payouts_claimId_unique index with E11000. isDuplicateKeyError only matches the idempotency index, so the error is rethrown and src/routes/decisions.js:92 answers 'safe to retry with the same Idempotency-Key'. Fix: map a duplicate key on cds_payouts_claimId_unique to 409 or another clear status inside the transaction, or check for an existing payout before inserting.

   Failure scenario: Ops resets a claim to PENDING after a data fix but leaves the old payout. Every approval aborts with E11000, the adjuster keeps getting 500 'safe to retry', and retrying never succeeds.

5. 🟡 Nit `src/services/fraudSignalService.js:132`: A late high score reports action PAYOUT_HELD even when no payout was found and nothing was held. In applySignal, action is set from the claim status alone, while holdPayoutAndAlert returns payout:null when no Payout exists. Fix: return PAYOUT_HELD only when a payout was actually held; otherwise use something like ALERT_RAISED or PAYOUT_MISSING.

   Failure scenario: Claim is APPROVED but its payout row is missing. A 0.9 score arrives and the response and audit entry say action=PAYOUT_HELD with payout:null. Downstream systems or reviewers think the money was stopped.

6. 🟡 Nit `src/routes/webhooks.js:18`: The webhook signature is checked against the decompressed body, not 'the body exactly as sent' as the code comment says. express.raw inflates gzip/deflate/br by default, so rawBody is the decoded bytes. Fix: pass inflate:false (and reject Content-Encoding), or document that the signature covers the decoded body.

   Failure scenario: A sender gzips the JSON and signs the compressed bytes it sends, as many webhook senders do. The service HMACs the inflated JSON, so every delivery fails with 401 INVALID_SIGNATURE.

7. 🟡 Nit `src/auth.js:18`: Clients that send the auth scheme in lowercase are refused. The regex requires exactly 'Bearer ', but RFC 7235 says auth scheme names are case-insensitive. Fix: match the scheme case-insensitively, for example /^Bearer /i on the scheme part only.

   Failure scenario: A client sends 'Authorization: bearer <valid adjuster JWT>' and gets 401 MALFORMED_TOKEN.

8. 🟡 Nit `src/services/decisionService.js:14`: A retry with the same Idempotency-Key is refused with 422 if the claim id's hex case differs from the first request. hashRequest hashes the claimId string as given, while isValidObjectId accepts upper-case hex that refers to the same claim. Fix: lower-case the claimId (or hash String(new ObjectId(claimId))) before hashing and storing.

   Failure scenario: The first POST /claims/65AB.../decision succeeds. A retry from a client that lower-cases URLs, POST /claims/65ab.../decision with the same key, gets 422 IDEMPOTENCY_KEY_REUSED instead of the stored 200.

9. 🟡 Nit `src/auth.js:25`: Any HS256 token signed with AUTH_JWT_SECRET is accepted, whatever its audience, issuer or lifetime. jwt.verify is called without audience or issuer, and no maximum exp - iat is enforced. Fix: require and check aud/iss and cap token lifetime, for example with the maxAge option.

   Failure scenario: A token with roles:['adjuster'] minted with the same secret for another service, or with exp set years ahead, can decide claims for its whole lifetime, and nothing can revoke it.

10. 🟡 Nit `src/config.js:46`: PORT set to whitespace or hex passes validation and binds an unexpected port. Number(' ') is 0, so the server takes a random port, and Number('0x50') is 80. Fix: check env.PORT against /^\d+$/ before converting it.

    Failure scenario: PORT=' ' slips in from a templated env file. The service starts on a random port, the load balancer health checks fail, and startup reports success.
