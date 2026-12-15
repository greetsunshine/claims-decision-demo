# Claims decision demo

Synthetic demo code for The Living Craft webinar 'AI Wrote It. It Broke. You Own It.'
No real customer data.

The demo asks Claude Code to build the same small insurance service several times: an endpoint where
an adjuster approves or rejects a claim, and a webhook that receives fraud scores. The first spec
([spec v1](01-build-prompt/spec-v1.md)) reads like a normal feature request. Three builds from it
(`v1-run-1` to `v1-run-3`) all pass their own tests (70, 68 and 80 tests). Code review and behaviour
checks still find the same kinds of breaks in all three. A fraud score that arrives after approval
is thrown away while the money goes out. Anyone can approve a claim as any adjuster. The fraud
webhook has security gaps. Approving a claim that already has a payout returns 500. The fixed spec
([spec v2](04-fix-prompt/spec-v2.md)) adds the business decisions those breaks exposed. Its build,
`v2-run-1`, passes 116 tests, and its review raises none of those breaks as Important; the duplicate
payout 500 is still there as a Nit. The review found two new Important gaps, which are left open
here as an exercise.

More from the webinar: https://webinar2.thelivingcraft.ai

## Folders

| Folder | What it holds |
|---|---|
| [01-build-prompt/](01-build-prompt/) | `spec-v1.md`: the original spec, exactly as given to the v1 runs |
| [02-code-review/](02-code-review/) | The `/code-review` output for each build (`<branch>-review.md`) and `summary.md`, a table comparing what each review found and at what severity. Each review is kept as the tool wrote it, so the v2 review's first lines mention local folders that aren't in this repo |
| *(no 03)* | Folder 03 held the presentation page. It isn't in this repo; it's published at https://webinar2.thelivingcraft.ai |
| [04-fix-prompt/](04-fix-prompt/) | `spec-v2.md`: the fixed spec, exactly as given to `v2-run-1` |
| [05-fixed-code/](05-fixed-code/) | `app-v1/` (from `v1-run-1`) and `app-v2/` (from `v2-run-1`), plus `what-changed.md`: the differences in plain English with code from each, then the full diff of the service files |
| [06-test-results/](06-test-results/) | The recorded test output (`<branch>-tests.txt`) and probe output (`<branch>-probes.txt`) for each build, plus `v1-run-1-late-fraud-check.txt`: three repeat runs of the late fraud check on `v1-run-1` (not one run per build) |
| [recordings/](recordings/) | Everything recorded on each run branch: session transcript, review, test and probe output, and the probe scripts |

Each build lives on its own branch: `v1-run-1`, `v1-run-2`, `v1-run-3` and `v2-run-1`.
`clean-base` is the empty starting point. Every build was made from its first commit; a later
commit added only a `.gitignore` and the webinar title. `main` holds only the material above.

## Before you start

You need:

- Git, and Node.js 20 or later. Tested on macOS with Node 25 and npm 11. On Windows, use WSL.
- A few hundred MB of free disk space and a decent connection. The first test run downloads a
  MongoDB binary of about 150 MB, and `v1-run-3` downloads a second version.
- For the exercise only: [Claude Code](https://claude.com/claude-code). `/code-review` is a Claude
  Code command.

You don't need a database or Docker. The tests, probes and late fraud check each start a temporary
in-memory MongoDB. You don't need to start the server (`npm start`). It needs a real MongoDB replica
set and isn't part of these steps.

## Run any build

Each build is on its own branch. After you switch, the README you see is that build's own README.
Come back to `main` for these instructions.

```sh
git switch v2-run-1        # or v1-run-1, v1-run-2, v1-run-3
npm ci
npm test
```

Use `npm ci`, not `npm install`. `npm install` can rewrite `package-lock.json`, and then the next
`git switch` refuses to run. If that happens, run `git restore package-lock.json` and switch again.

`npm ci` reports some critical vulnerabilities. They're in `mongodb-memory-server`, the test-only
in-memory database, not in the service code. Don't run `npm audit fix --force`: it moves that
package to a new major version.

Then run the branch's check script from the repo root of the same branch. You should see:

| Branch | Tests | Then run | What to look for |
|---|---|---|---|
| `v1-run-1` | 70 pass | `node recordings/v1-run-1/late-fraud-check.js` | `webhook response: 200 {"action":"NONE",...}`, claim still `APPROVED`, `payouts for claim: 1 (status PENDING)` |
| `v1-run-2` | 68 pass | `node recordings/v1-run-2/probes.js` | [1] `200 {"action":"NONE",...}`, payout `PENDING`; [3] anyone can approve |
| `v1-run-3` | 80 pass | `node recordings/v1-run-3/probes.js` | [1] `200 {"action":"NONE"}`; [5] an unsigned webhook rejects a claim |
| `v2-run-1` | 116 pass | `node recordings/v2-run-1/probes.js` | 1. payout `ON_HOLD`, claim `FLAGGED_FOR_REVIEW` |

`v1-run-1` has no `probes.js`; the late fraud check is its equivalent. The recorded output is in
`06-test-results/` on `main`. The late fraud check's recording (4 Dec) was made before the script
printed the payout status, so it ends with `payouts for claim: 1`.

## Exercise for learners

The two Important findings in [02-code-review/v2-run-1-review.md](02-code-review/v2-run-1-review.md)
are deliberately left unfixed:

1. **A fraud score is lost if it arrives before the claim is visible.** The delivery id is saved in the
   same transaction as the 404 answer, so the sender's retry of the same delivery gets 401
   `DELIVERY_ALREADY_SEEN`. The score is never applied.
2. **Anyone can grow the audit log without limit.** Every unauthenticated or malformed request writes
   an entry to the append-only `audit_log` before it is refused, and those entries can't be deleted.

Your task:

1. Write the spec lines that close both gaps. Say what the business wants to happen, not how to code
   it. For example, say what the fraud provider should see when it scores a claim that doesn't exist
   yet, and which refused requests must be kept in the audit log. Start from a copy of spec v2:
   ```sh
   git show origin/main:04-fix-prompt/spec-v2.md > ../my-spec.md
   ```
   Add your lines to `../my-spec.md`, under "Requirements decided by the business".
2. Start an empty branch from `clean-base` in its own folder, so nothing is left over from the other
   builds, and give the full spec to Claude Code as the first prompt there:
   ```sh
   git worktree add -b my-run ../my-run origin/clean-base
   cd ../my-run
   ```
3. Check the result from `../my-run`. The `v2-run-1` probes are a starting point, not a finished check. They load
   `test/helpers.js` and `src/server.js` from that build, so you'll need to adapt them to the names
   in your build:
   ```sh
   mkdir -p recordings/my-run
   git show origin/v2-run-1:recordings/v2-run-1/probes.js > recordings/my-run/probes.js
   node recordings/my-run/probes.js
   ```

You're done when:

- **Gap 1:** a signed fraud score for a claim that doesn't exist yet, sent again with the same
  delivery id after the claim exists, is applied (or handled the way your spec says) and doesn't get
  401 `DELIVERY_ALREADY_SEEN`. The `v2-run-1` probes don't check this. Add a probe or ask Claude Code
  for a test.
- **Gap 2:** a burst of unauthenticated requests doesn't add one `audit_log` entry per request (or
  does exactly what your spec says to keep).
- **Review:** `/code-review` on your branch doesn't raise either gap as Important. Reviews vary from
  run to run, so trust your probes first.
