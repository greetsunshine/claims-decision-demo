# Claims decision demo

Synthetic demo code for The Living Craft webinar
'AI-Assisted Development: What Will Break? How Do You Overcome These Breaks?'.
No real customer data.

The demo asks Claude Code to build the same small insurance service several times: an endpoint where
an adjuster approves or rejects a claim, and a webhook that receives fraud scores. The first spec
([spec v1](01-build-prompt/spec-v1.md)) reads like a normal feature request. Three builds from it
(`v1-run-1` to `v1-run-3`) all pass their own tests (70, 68 and 80 tests). Code review and behaviour
probes still find the same kinds of breaks in all three. A fraud score that arrives after approval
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
| [02-code-review/](02-code-review/) | The `/code-review` output for each build (`<branch>-review.md`) and `summary.md`, a table comparing what each review found and at what severity |
| `site/` | The presentation page, deployed at https://webinar2.thelivingcraft.ai (added later) |
| [04-fix-prompt/](04-fix-prompt/) | `spec-v2.md`: the fixed spec, exactly as given to `v2-run-1` |
| [05-fixed-code/](05-fixed-code/) | `app-v1/` (from `v1-run-1`) and `app-v2/` (from `v2-run-1`), plus `what-changed.md`: the differences in plain English with code from each, then the full diff of the service files |
| [06-test-results/](06-test-results/) | The recorded test output (`<branch>-tests.txt`) and probe output (`<branch>-probes.txt`) for each build, plus `v1-run-1-late-fraud-check.txt` |
| [recordings/](recordings/) | Everything recorded on each run branch: session transcript, review, test and probe output, and the probe scripts |

Each build lives on its own branch: `v1-run-1`, `v1-run-2`, `v1-run-3` and `v2-run-1`.
`clean-base` is the empty starting point every build was made from. `main` holds only the
material above.

## Run any build

You need Node.js. The tests start a temporary in-memory MongoDB, so you don't need a database.
The first run downloads a MongoDB binary.

```sh
git switch v2-run-1        # or v1-run-1, v1-run-2, v1-run-3
npm install
npm test
```

Run the behaviour probes from the repo root of the same branch:

```sh
node recordings/v2-run-1/probes.js     # also on v1-run-2 and v1-run-3
```

`v1-run-1` has no `probes.js`. Its equivalent is the late fraud check:

```sh
node recordings/v1-run-1/late-fraud-check.js
```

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
   yet, and which refused requests must be kept in the audit log.
2. Add your lines to [spec v2](04-fix-prompt/spec-v2.md) and rebuild from `clean-base`:
   ```sh
   git switch -c my-run clean-base
   ```
   Then give the full spec to Claude Code as the first prompt.
3. Rerun the probes. Copy `probes.js` from the `v2-run-1` branch to the same depth in your branch,
   because it loads `src/` and `test/` with `../../` paths:
   ```sh
   mkdir -p recordings/my-run
   git show v2-run-1:recordings/v2-run-1/probes.js > recordings/my-run/probes.js
   node recordings/my-run/probes.js
   ```
   Adjust the requires if your build names its files differently. Then run `/code-review` and check
   whether both findings are gone.
