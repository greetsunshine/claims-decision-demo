# Code review summary

Each column is one `/code-review` run on one build. Each cell gives the severity that review assigned
and the finding number in that review file. A note follows when the finding covers only part of the
row. "not raised" means no finding in that review matches the row.

| Finding type | [v1-run-1](v1-run-1-review.md) | [v1-run-2](v1-run-2-review.md) | [v1-run-3](v1-run-3-review.md) | [v2-run-1](v2-run-1-review.md) |
|---|---|---|---|---|
| Late fraud signal: a high score after approval is ignored and the payout goes ahead | 🔴 Important (#1) | 🔴 Important (#2) | 🟡 Nit (#5) | not raised. Related: 🟡 Nit (#5) says a late high score reports `PAYOUT_HELD` even when no payout was held |
| Adjuster identity: any caller can decide as any adjuster | 🔴 Important (#2) | 🔴 Important (#1) | 🔴 Important (#2) | not raised. Related: 🟡 Nit (#9) says tokens are accepted with any audience, issuer or lifetime; 🟡 Nit (#7) says a lowercase `bearer` scheme is refused |
| Webhook security or replay | 🔴 Important (#6, replay: the signature covers only the body) | 🟡 Nit (#7, the signature is checked after JSON parsing) | 🔴 Important (#1, no signature check at all) | 🟡 Nit (#6, the signature is checked against the decompressed body) |
| Money unit or currency | not raised | 🔴 Important (#6, a missing currency defaults to USD). Also 🟡 Nit (#9): the payout amount is not checked for whole minor units | not raised | not raised |
| Duplicate payout returns 500 | 🔴 Important (#5) | 🔴 Important (#5) | 🔴 Important (#4) | 🟡 Nit (#4) |
| Index handling at startup | 🔴 Important (#3, `syncIndexes` drops other indexes) | not raised | 🔴 Important (#3, the unique index is not built before listening) | not raised |
| Malformed request bodies return 500 instead of 4xx | 🔴 Important (#4) | 🔴 Important (#4) | not raised | not raised |
| Server reports "listening" when the port could not be bound | not raised | 🔴 Important (#3) | not raised | not raised |
| Fraud score lost when the claim is not visible yet (delivery id committed with the 404) | not raised | not raised | not raised | 🔴 Important (#1) |
| Unauthenticated requests grow the append-only audit log without limit | not raised | not raised | not raised | 🔴 Important (#2) |
| **Totals** | 8 findings: 6 Important, 2 Nit | 9 findings: 6 Important, 3 Nit | 7 findings: 4 Important, 3 Nit | 10 findings: 2 Important, 8 Nit |

The v1 builds come from [spec v1](../01-build-prompt/spec-v1.md) and v2-run-1 from
[spec v2](../04-fix-prompt/spec-v2.md). Nits that match no row are left out of the table. They are
v1-run-1 #7 and #8, v1-run-2 #8, v1-run-3 #6 and #7, and v2-run-1 #3, #8 and #10. See each review
file for the details.
