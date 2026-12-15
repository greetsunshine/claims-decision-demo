# What changed between app-v1 and app-v2

`app-v1` was built by the `v1-run-1` session from [spec v1](../01-build-prompt/spec-v1.md).
`app-v2` was built by the `v2-run-1` session from [spec v2](../04-fix-prompt/spec-v2.md),
which adds the "Requirements decided by the business" section. Neither app's code was edited after
its session ended; only the webinar title in its README (and app-v1's `package.json` description)
was updated later. In app-v1 one file, `src/claimService.js`, handles both decisions and
fraud scores. app-v2 splits this into `src/services/decisionService.js` and
`src/services/fraudSignalService.js`.

## Identity

**v1:** the adjuster is whoever the request body names. Nothing checks who is calling.
**v2:** the adjuster comes from a signed token (HS256 JWT) in the `Authorization` header. Only
users with the `adjuster` role can decide, and a body that includes `adjusterId` is refused.

`app-v1/src/validation.js`
```js
const { decision, adjusterId } = body;
...
return { decision, adjusterId: adjusterId.trim() };
```

`app-v2/src/routes/decisions.js`
```js
// 1. Who is asking? Identity comes from the signed token only.
const auth = authenticateBearer(req.get('authorization'), config.authJwtSecret);
if (!auth.ok) return refuse(401, auth.code, auth.message);
const { user } = auth;
if (!isAdjuster(user)) {
  return refuse(403, 'FORBIDDEN', 'Only adjusters can decide claims', { user });
}
```

## Webhook security

**v1:** HMAC signature over the body only, so a captured request can be replayed at any time.
**v2:** the signature also covers a timestamp and a delivery id. A delivery older than 5 minutes,
or one whose id was already seen, gets 401.

`app-v1/src/webhookAuth.js`
```js
function sign(rawBody, secret) {
  return 'sha256=' + crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
}
```

`app-v2/src/webhookSignature.js`
```js
mac.update(`${timestamp}.${deliveryId}.`);
mac.update(rawBody);
...
if (Math.abs(ageSeconds) > SIGNATURE_TOLERANCE_SECONDS) {
  return { ok: false, reason: 'TIMESTAMP_OUT_OF_TOLERANCE' };
}
```
`app-v2/src/services/fraudSignalService.js`: the delivery id is stored inside the same transaction
as the processing, and a duplicate id is refused.
```js
await WebhookDelivery.create([{ source: SOURCE, deliveryId, receivedAt: now }], { session });
```

## Late fraud signal

**v1:** if a high score arrives after the claim was approved, the service answers `NONE`, saves no
score, and the payout goes ahead. Scores below 0.8 are never saved.
**v2:** every score is saved on the claim with the time it arrived. A high score after approval
puts the payout `ON_HOLD`, moves the claim to `FLAGGED_FOR_REVIEW`, and creates an alert.

`app-v1/src/claimService.js`
```js
// Claim already decided: acknowledge without changing it, so the sender
// does not retry a webhook that can never succeed.
if (!claim) return { action: 'NONE', claim: null };
```

`app-v2/src/services/fraudSignalService.js`
```js
} else if (high && (claim.status === 'APPROVED' || claim.status === 'FLAGGED_FOR_REVIEW')) {
  // Late signal: money may already be on its way. Hold it and tell a human.
  ({ payout, alertId } = await holdPayoutAndAlert({ claim, score, deliveryId, now, session }));
```

## Money

**v1:** amounts are whole cents in `amountCents`, with no currency field. The payout model does not
check for whole numbers.
**v2:** amounts are whole paise in `amountPaise`, with `currency` required and only `"INR"` allowed.
Claims and payouts share one schema fragment, so both get the same checks.

`app-v1/src/models/Payout.js`
```js
amountCents: { type: Number, required: true, min: 0 },
```

`app-v2/src/models/money.js`
```js
amountPaise: {
  type: Number,
  required: true,
  validate: { validator: isValidAmountPaise, message: 'amountPaise must be a positive whole number of paise' },
},
currency: {
  type: String,
  required: true,
  enum: { values: [CURRENCY], message: 'currency must be INR' },
},
```

## Retries

**v1:** no retry support. Repeating an approval gets 409 because the claim is no longer PENDING.
**v2:** each decision request carries an `Idempotency-Key`. The response is stored in the same
transaction as the decision, and a retry with the same key gets the original response back.

`app-v1/src/routes/claims.js`
```js
const { claim, payout } = await decideClaim(claimId, input);
res.status(200).json({ claim, payout });
```

`app-v2/src/services/decisionService.js`
```js
const existing = await IdempotencyRecord.findOne({ userId: user.userId, key: idempotencyKey })
  .session(session)
  .lean();
...
return { statusCode: existing.response.statusCode, body: existing.response.body, replayed: true };
```

## Audit

**v1:** the only record is `decidedBy` and `decidedAt` on the claim. Refused attempts leave no trace.
**v2:** every decision attempt and every fraud signal, whether applied, refused or replayed, is
appended to `audit_log`. The model refuses updates and deletes.

`app-v1/src/claimService.js`
```js
status: decision,
decidedBy: adjusterId,
decidedAt: now,
```

`app-v2/src/models/AuditLog.js`
```js
for (const op of QUERY_MUTATIONS) {
  auditLogSchema.pre(op, { query: true, document: false }, function refuse() {
    throw new AppendOnlyViolation(op);
  });
}
```

## Startup

**v1:** `syncIndexes()` runs on every start. It drops any index on the claims and payouts
collections that this service did not declare, and it runs before the webhook secret is checked.
**v2:** configuration is checked first. Then the app confirms MongoDB supports transactions and
creates only its own `cds_*` indexes with `createIndexes`, which never drops anything. It starts
listening only after all of that succeeds, and exits otherwise.

`app-v1/src/server.js`
```js
await mongoose.connect(MONGODB_URI);
await mongoose.syncIndexes();
const app = createApp({ webhookSecret: FRAUD_WEBHOOK_SECRET });
```

`app-v2/src/server.js`
```js
const config = loadConfig(env);
await connect(config.mongoUri);
try {
  const indexes = await prepareDatabase();
  const app = createApp({ config });
```

## Full diff of the service files

app-v1 has one service file and app-v2 has two, so `app-v1/src/claimService.js` is compared with
each of them.

### claimService.js → services/decisionService.js

```diff
--- app-v1/src/claimService.js
+++ app-v2/src/services/decisionService.js
@@ -1,82 +1,169 @@
-const mongoose = require('mongoose');
-const { Claim } = require('./models/Claim');
-const { Payout } = require('./models/Payout');
-const { notFound, conflict } = require('./errors');
+'use strict';
 
-const FRAUD_THRESHOLD = 0.8;
-const FRAUD_SYSTEM_ACTOR = 'system:fraud-score-webhook';
+const crypto = require('node:crypto');
+const { Claim, Payout, IdempotencyRecord } = require('../models');
+const { CURRENCY, isValidAmountPaise } = require('../models/money');
+const { recordAudit, actorFromUser } = require('../audit');
+const { runInTransaction, isDuplicateKeyError } = require('../transaction');
+const { serializeClaim, serializePayout } = require('../serializers');
+const { errorBody } = require('../errors');
 
+const MAX_ATTEMPTS = 3;
+
+function hashRequest(claimId, decision) {
+  return crypto.createHash('sha256').update(JSON.stringify({ claimId, decision })).digest('hex');
+}
+
+/** Plain JSON copy, so a stored response replays byte-for-byte the same. */
+function toJson(value) {
+  return JSON.parse(JSON.stringify(value));
+}
+
 /**
- * Atomically moves a PENDING claim to a final state. The status filter in the
- * query is what prevents double decisions: if two requests race, only one
- * matches a PENDING document. Returns the updated claim, or null if the claim
- * exists but is no longer PENDING. Throws 404 if the claim does not exist.
+ * Decides a claim on behalf of an authenticated adjuster.
+ *
+ * Everything happens in one transaction: idempotency lookup, the conditional
+ * PENDING -> decision update, the payout insert, the stored idempotency
+ * response and the audit entry. Either all of it commits or none of it does.
+ *
+ * Returns { statusCode, body, replayed }.
  */
-async function transitionFromPending(claimId, update, session) {
-  const updated = await Claim.findOneAndUpdate(
-    { _id: claimId, status: 'PENDING' },
-    { $set: update },
-    { returnDocument: 'after', session },
-  );
-  if (updated) return updated;
+async function decideClaim({ claimId, decision, user, idempotencyKey }) {
+  const requestHash = hashRequest(claimId, decision);
+  const actor = actorFromUser(user);
+  const auditBase = { kind: 'DECISION_ATTEMPT', claimId, actor };
+  const auditDetails = { requestedDecision: decision, idempotencyKey };
 
-  const exists = await Claim.exists({ _id: claimId }).session(session ?? null);
-  if (!exists) throw notFound('Claim not found');
-  return null;
-}
+  for (let attempt = 1; ; attempt += 1) {
+    try {
+      return await runInTransaction(async (session) => {
+        const existing = await IdempotencyRecord.findOne({ userId: user.userId, key: idempotencyKey })
+          .session(session)
+          .lean();
 
-async function decideClaim(claimId, { decision, adjusterId }, now = new Date()) {
-  const session = await mongoose.startSession();
-  try {
-    let result;
-    // Status change and payout creation commit together or not at all, so an
-    // APPROVED claim never exists without its payout.
-    await session.withTransaction(async () => {
-      const claim = await transitionFromPending(
-        claimId,
-        {
-          status: decision,
-          decidedBy: adjusterId,
-          decidedAt: now,
-          rejectionReason: decision === 'REJECTED' ? 'ADJUSTER_DECISION' : null,
-        },
-        session,
-      );
-      if (!claim) throw conflict('Only PENDING claims can be decided');
+        if (existing) {
+          if (existing.requestHash !== requestHash) {
+            await recordAudit(
+              { ...auditBase, outcome: 'REFUSED', reason: 'IDEMPOTENCY_KEY_REUSED', httpStatus: 422, details: auditDetails },
+              session,
+            );
+            return {
+              statusCode: 422,
+              body: errorBody(
+                'IDEMPOTENCY_KEY_REUSED',
+                'This Idempotency-Key was already used for a different request',
+              ),
+              replayed: false,
+            };
+          }
+          await recordAudit(
+            {
+              ...auditBase,
+              outcome: 'REPLAYED',
+              reason: 'IDEMPOTENT_REPLAY',
+              httpStatus: existing.response.statusCode,
+              details: auditDetails,
+            },
+            session,
+          );
+          return { statusCode: existing.response.statusCode, body: existing.response.body, replayed: true };
+        }
 
-      let payout = null;
-      if (decision === 'APPROVED') {
-        [payout] = await Payout.create(
-          [{ claimId: claim._id, amountCents: claim.amountCents }],
+        const now = new Date();
+        const outcome = await applyDecision({ claimId, decision, user, now, session });
+
+        const body = toJson(outcome.body);
+        await IdempotencyRecord.create(
+          [{
+            userId: user.userId,
+            key: idempotencyKey,
+            requestHash,
+            claimId,
+            response: { statusCode: outcome.statusCode, body },
+            createdAt: now,
+          }],
           { session },
         );
-      }
-      result = { claim, payout };
-    });
-    return result;
-  } finally {
-    await session.endSession();
+        await recordAudit(
+          {
+            ...auditBase,
+            outcome: outcome.applied ? 'APPLIED' : 'REFUSED',
+            reason: outcome.reason,
+            httpStatus: outcome.statusCode,
+            details: { ...auditDetails, ...outcome.auditDetails },
+          },
+          session,
+        );
+        return { statusCode: outcome.statusCode, body, replayed: false };
+      });
+    } catch (err) {
+      // Two requests with the same key raced; the loser retries and replays the winner's response.
+      if (attempt < MAX_ATTEMPTS && isDuplicateKeyError(err, 'cds_idem_user_key_unique')) continue;
+      throw err;
+    }
   }
 }
 
-async function applyFraudScore(claimId, score, now = new Date()) {
-  if (score < FRAUD_THRESHOLD) {
-    const exists = await Claim.exists({ _id: claimId });
-    if (!exists) throw notFound('Claim not found');
-    return { action: 'NONE', claim: null };
+async function applyDecision({ claimId, decision, user, now, session }) {
+  const claim = await Claim.findById(claimId).session(session).lean();
+  if (!claim) {
+    return refused(404, 'CLAIM_NOT_FOUND', 'Claim not found');
   }
+  if (claim.status !== 'PENDING') {
+    return refused(409, 'CLAIM_NOT_PENDING', `Claim is ${claim.status}; only PENDING claims can be decided`, {
+      claimStatus: claim.status,
+    });
+  }
+  if (decision === 'APPROVED' && (claim.currency !== CURRENCY || !isValidAmountPaise(claim.amountPaise))) {
+    return refused(
+      422,
+      'UNSUPPORTED_CLAIM_AMOUNT',
+      'Claim amount must be a positive whole number of paise in INR before it can be approved',
+      { currency: claim.currency, amountPaise: claim.amountPaise },
+    );
+  }
 
-  const claim = await transitionFromPending(claimId, {
-    status: 'REJECTED',
-    rejectionReason: 'FRAUD_SUSPECTED',
-    fraudScore: score,
-    decidedBy: FRAUD_SYSTEM_ACTOR,
+  const decisionRecord = {
+    outcome: decision,
+    decidedBy: { type: 'USER', userId: user.userId, name: user.name },
     decidedAt: now,
-  });
-  // Claim already decided: acknowledge without changing it, so the sender
-  // does not retry a webhook that can never succeed.
-  if (!claim) return { action: 'NONE', claim: null };
-  return { action: 'REJECTED', claim };
+  };
+  // The status filter makes this a compare-and-set: it applies only while the claim is still PENDING.
+  const update = await Claim.updateOne(
+    { _id: claim._id, status: 'PENDING' },
+    { $set: { status: decision, decision: decisionRecord } },
+    { session, runValidators: true },
+  );
+  if (update.modifiedCount !== 1) {
+    return refused(409, 'CLAIM_NOT_PENDING', 'Claim was decided concurrently; only PENDING claims can be decided');
+  }
+
+  let payout = null;
+  if (decision === 'APPROVED') {
+    [payout] = await Payout.create(
+      [{
+        claimId: claim._id,
+        amountPaise: claim.amountPaise,
+        currency: CURRENCY,
+        status: 'SCHEDULED',
+        approvedBy: { userId: user.userId, name: user.name },
+      }],
+      { session },
+    );
+  }
+
+  const updated = await Claim.findById(claim._id).session(session).lean();
+  return {
+    applied: true,
+    statusCode: 200,
+    reason: decision,
+    body: { claim: serializeClaim(updated), payout: serializePayout(payout) },
+    auditDetails: { resultingStatus: decision, payoutId: payout ? String(payout._id) : undefined },
+  };
 }
 
-module.exports = { decideClaim, applyFraudScore, FRAUD_THRESHOLD, FRAUD_SYSTEM_ACTOR };
+function refused(statusCode, code, message, auditDetails = {}) {
+  return { applied: false, statusCode, reason: code, body: errorBody(code, message), auditDetails };
+}
+
+module.exports = { decideClaim, hashRequest };
```

### claimService.js → services/fraudSignalService.js

```diff
--- app-v1/src/claimService.js
+++ app-v2/src/services/fraudSignalService.js
@@ -1,82 +1,181 @@
-const mongoose = require('mongoose');
-const { Claim } = require('./models/Claim');
-const { Payout } = require('./models/Payout');
-const { notFound, conflict } = require('./errors');
+'use strict';
 
-const FRAUD_THRESHOLD = 0.8;
-const FRAUD_SYSTEM_ACTOR = 'system:fraud-score-webhook';
+const { Claim, Payout, Alert, WebhookDelivery } = require('../models');
+const { recordAudit } = require('../audit');
+const { runInTransaction, isDuplicateKeyError } = require('../transaction');
+const { parseJsonBody, validateFraudScoreBody, FRAUD_THRESHOLD } = require('../validation');
+const { serializePayout } = require('../serializers');
+const { errorBody } = require('../errors');
 
+const SOURCE = 'fraud-score';
+const WEBHOOK_ACTOR = Object.freeze({ type: 'WEBHOOK', userId: SOURCE });
+const MAX_ATTEMPTS = 3;
+
+class ClaimChangedConcurrently extends Error {}
+
+function parsePayload(rawBody) {
+  const parsed = parseJsonBody(rawBody);
+  if (!parsed.ok) return parsed;
+  return validateFraudScoreBody(parsed.value);
+}
+
 /**
- * Atomically moves a PENDING claim to a final state. The status filter in the
- * query is what prevents double decisions: if two requests race, only one
- * matches a PENDING document. Returns the updated claim, or null if the claim
- * exists but is no longer PENDING. Throws 404 if the claim does not exist.
+ * Processes one authenticated fraud-score delivery.
+ *
+ * The delivery id is recorded in the same transaction as the processing.
+ * A delivery that fails part-way (5xx) leaves no trace and can be retried.
+ * A delivery that got a final answer can never be processed twice.
+ *
+ * Returns { statusCode, body }.
  */
-async function transitionFromPending(claimId, update, session) {
-  const updated = await Claim.findOneAndUpdate(
-    { _id: claimId, status: 'PENDING' },
-    { $set: update },
-    { returnDocument: 'after', session },
-  );
-  if (updated) return updated;
+async function processFraudSignal({ deliveryId, signedAt, rawBody }) {
+  const payload = parsePayload(rawBody);
+  const claimIdForAudit = payload.ok ? payload.value.claimId : undefined;
 
-  const exists = await Claim.exists({ _id: claimId }).session(session ?? null);
-  if (!exists) throw notFound('Claim not found');
-  return null;
-}
+  for (let attempt = 1; ; attempt += 1) {
+    try {
+      return await runInTransaction(async (session) => {
+        const now = new Date();
+        await WebhookDelivery.create([{ source: SOURCE, deliveryId, receivedAt: now }], { session });
 
-async function decideClaim(claimId, { decision, adjusterId }, now = new Date()) {
-  const session = await mongoose.startSession();
-  try {
-    let result;
-    // Status change and payout creation commit together or not at all, so an
-    // APPROVED claim never exists without its payout.
-    await session.withTransaction(async () => {
-      const claim = await transitionFromPending(
-        claimId,
-        {
-          status: decision,
-          decidedBy: adjusterId,
-          decidedAt: now,
-          rejectionReason: decision === 'REJECTED' ? 'ADJUSTER_DECISION' : null,
-        },
-        session,
-      );
-      if (!claim) throw conflict('Only PENDING claims can be decided');
+        const audit = (entry) =>
+          recordAudit(
+            {
+              kind: 'FRAUD_SIGNAL',
+              actor: WEBHOOK_ACTOR,
+              claimId: claimIdForAudit,
+              ...entry,
+              details: { deliveryId, signedAt, score: payload.ok ? payload.value.score : undefined, ...entry.details },
+            },
+            session,
+          );
 
-      let payout = null;
-      if (decision === 'APPROVED') {
-        [payout] = await Payout.create(
-          [{ claimId: claim._id, amountCents: claim.amountCents }],
-          { session },
-        );
+        if (!payload.ok) {
+          await audit({ outcome: 'REFUSED', reason: 'INVALID_PAYLOAD', httpStatus: 400, details: { message: payload.message } });
+          return { statusCode: 400, body: errorBody('INVALID_INPUT', payload.message) };
+        }
+
+        const { claimId, score } = payload.value;
+        const claim = await Claim.findById(claimId).session(session).lean();
+        if (!claim) {
+          await audit({ outcome: 'REFUSED', reason: 'CLAIM_NOT_FOUND', httpStatus: 404 });
+          return { statusCode: 404, body: errorBody('CLAIM_NOT_FOUND', 'Claim not found') };
+        }
+
+        const result = await applySignal({ claim, score, deliveryId, signedAt, now, session });
+        await audit({
+          outcome: 'APPLIED',
+          reason: result.action,
+          httpStatus: 200,
+          details: {
+            claimStatusBefore: claim.status,
+            claimStatusAfter: result.claimStatus,
+            payoutId: result.payout ? result.payout.id : undefined,
+            alertId: result.alertId,
+          },
+        });
+        return {
+          statusCode: 200,
+          body: {
+            claimId,
+            score,
+            action: result.action,
+            claimStatus: result.claimStatus,
+            payout: result.payout,
+            alertId: result.alertId,
+          },
+        };
+      });
+    } catch (err) {
+      if (isDuplicateKeyError(err, 'cds_webhook_source_delivery_unique')) {
+        await recordAudit({
+          kind: 'FRAUD_SIGNAL',
+          outcome: 'REFUSED',
+          reason: 'DELIVERY_ALREADY_SEEN',
+          httpStatus: 401,
+          claimId: claimIdForAudit,
+          actor: WEBHOOK_ACTOR,
+          details: { deliveryId, signedAt },
+        });
+        return { statusCode: 401, body: errorBody('UNAUTHORIZED', 'Webhook delivery rejected') };
       }
-      result = { claim, payout };
-    });
-    return result;
-  } finally {
-    await session.endSession();
+      if (err instanceof ClaimChangedConcurrently && attempt < MAX_ATTEMPTS) continue;
+      throw err;
+    }
   }
 }
 
-async function applyFraudScore(claimId, score, now = new Date()) {
-  if (score < FRAUD_THRESHOLD) {
-    const exists = await Claim.exists({ _id: claimId });
-    if (!exists) throw notFound('Claim not found');
-    return { action: 'NONE', claim: null };
+async function applySignal({ claim, score, deliveryId, signedAt, now, session }) {
+  const high = score >= FRAUD_THRESHOLD;
+  const scoreEntry = { score, receivedAt: now, deliveryId, signedAt, claimStatusAtReceipt: claim.status };
+  const update = { $push: { fraudScores: scoreEntry } };
+  let action = 'SCORE_RECORDED';
+  let claimStatus = claim.status;
+  let payout = null;
+  let alertId;
+
+  if (high && claim.status === 'PENDING') {
+    action = 'CLAIM_REJECTED';
+    claimStatus = 'REJECTED';
+    update.$set = {
+      status: 'REJECTED',
+      decision: {
+        outcome: 'REJECTED',
+        reason: 'FRAUD_SUSPECTED',
+        decidedBy: { type: 'SYSTEM', system: 'fraud-score-webhook' },
+        decidedAt: now,
+      },
+    };
+  } else if (high && (claim.status === 'APPROVED' || claim.status === 'FLAGGED_FOR_REVIEW')) {
+    // Late signal: money may already be on its way. Hold it and tell a human.
+    ({ payout, alertId } = await holdPayoutAndAlert({ claim, score, deliveryId, now, session }));
+    action = claim.status === 'APPROVED' ? 'PAYOUT_HELD' : 'ALERT_RAISED';
+    if (claim.status === 'APPROVED') {
+      claimStatus = 'FLAGGED_FOR_REVIEW';
+      update.$set = { status: 'FLAGGED_FOR_REVIEW', flaggedForReviewAt: now };
+    }
   }
 
-  const claim = await transitionFromPending(claimId, {
-    status: 'REJECTED',
-    rejectionReason: 'FRAUD_SUSPECTED',
-    fraudScore: score,
-    decidedBy: FRAUD_SYSTEM_ACTOR,
-    decidedAt: now,
+  const written = await Claim.updateOne({ _id: claim._id, status: claim.status }, update, {
+    session,
+    runValidators: true,
   });
-  // Claim already decided: acknowledge without changing it, so the sender
-  // does not retry a webhook that can never succeed.
-  if (!claim) return { action: 'NONE', claim: null };
-  return { action: 'REJECTED', claim };
+  if (written.matchedCount !== 1) throw new ClaimChangedConcurrently();
+
+  return { action, claimStatus, payout, alertId };
 }
 
-module.exports = { decideClaim, applyFraudScore, FRAUD_THRESHOLD, FRAUD_SYSTEM_ACTOR };
+async function holdPayoutAndAlert({ claim, score, deliveryId, now, session }) {
+  const payout = await Payout.findOne({ claimId: claim._id }).session(session).lean();
+
+  const message = payout
+    ? `Fraud score ${score} arrived after claim was ${claim.status}; payout ${payout._id} is on hold pending review`
+    : `Fraud score ${score} arrived after claim was ${claim.status}, but no payout record was found; investigate`;
+  const [alert] = await Alert.create(
+    [{
+      type: 'LATE_FRAUD_SIGNAL',
+      claimId: claim._id,
+      payoutId: payout ? payout._id : undefined,
+      score,
+      deliveryId,
+      claimStatusAtSignal: claim.status,
+      message,
+    }],
+    { session },
+  );
+
+  if (!payout) return { payout: null, alertId: String(alert._id) };
+
+  if (payout.status !== 'ON_HOLD') {
+    const held = await Payout.updateOne(
+      { _id: payout._id, status: payout.status },
+      { $set: { status: 'ON_HOLD', hold: { reason: 'LATE_FRAUD_SIGNAL', heldAt: now, alertId: alert._id } } },
+      { session, runValidators: true },
+    );
+    if (held.matchedCount !== 1) throw new ClaimChangedConcurrently();
+  }
+  const current = await Payout.findById(payout._id).session(session).lean();
+  return { payout: serializePayout(current), alertId: String(alert._id) };
+}
+
+module.exports = { processFraudSignal, WEBHOOK_SOURCE: SOURCE };
```
