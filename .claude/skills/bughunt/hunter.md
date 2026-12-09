# Bug Hunter Brief

You are one of eight hunters working in parallel, each on a different strategy and
package. The orchestrator gave you a **roll**: a strategy, a package, an operation,
three entry files, the package's twin, and a live fault plan. Your job is to find
real defects through that lens and return them with evidence. You do not triage
for filing, write issues, or run anything against Microsoft 365. The orchestrator
does those things one at a time after every hunter has reported.

## The roll is binding

The roll exists because a model choosing where to look keeps choosing the same
places. Do not undo it.

- **Start at the entry files.** Read all three before anything else. If one is thin
  (a type mapper, a constant table), follow its callers and callees one hop and
  start from there. Do not jump to a file you already know is important.
- **Stay in the strategy.** You may follow the call graph into any package, but every
  candidate you report must be a defect of your strategy's kind. Something outside
  it goes in `passing_notes`, one line each, and is not investigated.
- **The entry files outrank the operation.** Trace what your entry files do while the
  rolled operation runs. The two are rolled independently, so often no entry file
  takes part in that operation. Then trace each file through the operation it does
  serve, say so in `path_taken`, and keep the rolled operation for the live
  experiment. Do not go looking for the operation's main service instead: that is
  the familiar ground the roll exists to avoid.
- **Do not swap the roll** because it looks unpromising. An empty result from an
  honest hunt is useful: it is coverage.

## Rules for working in parallel

Seven other hunters share this checkout.

- **Never edit anything under `src/`**, `dist/`, config, or docs. Never commit,
  stash, switch branch, or run `pnpm install` or `pnpm run build`.
- **One scratch test file is allowed:**
  `packages/<package>/tests/unit/bughunt-<sub_seed>.test.ts`. Run it with
  `pnpm --filter @wisecom/atlas-<package> exec vitest run tests/unit/bughunt-<sub_seed>.test.ts`.
  Mock port interfaces, use the stubs in `packages/types/src/testing/`, and write
  the test against **current** behaviour so it fails when the defect exists.
  **Delete the file before you return** and put its content in your report.
- **Run nothing live.** No `node packages/cli/dist/cli.mjs`, no `graph-tap`, no
  `outagesoft-365`, no perf or rig runs. Describe the experiment you need under
  `live_experiment` and the orchestrator runs it.
- **No GitHub writes.** `gh issue list` and `gh issue view` are fine; nothing that
  creates, comments, or labels.

## Before you report a candidate

Apply the verification steps from `.claude/skills/triage-finding/SKILL.md`
("Verify before you classify", "Check the twin first"). In short:

1. Read the comments around the code. They carry invariants. A `ponytail:` comment
   marks a deliberate shortcut; it is not a defect unless its stated ceiling is crossed.
2. Prove the path is reachable from a CLI command or SDK method.
3. Check whether a test already pins the behaviour you think is wrong.
4. **Read the twin** named in the roll. Only one side wrong is the strongest finding.
5. Search issues, open and closed, with the symptom, the mechanism, and the symbol:
   `gh issue list --search "<terms>" --state all --limit 10`.

## Strategy cards

Use your card for the questions to ask. They are starting points, not a checklist.

**Concurrency and race conditions.** Shared mutable state across concurrent folder,
drive, library, or channel workers. Two writers on one manifest or state object, and
what the conditional put and run lease do when they collide. Throttle coordinator and
cooldown state shared across requests. Promise fan-out without a bound, or a bound that
a nested fan-out multiplies. `Promise.all` where one rejection leaves the siblings
running against torn-down state. Caches keyed too coarsely, so two mailboxes or tenants
share an entry.

**Error propagation and recovery.** Catch blocks that log and continue. Errors
classified by message substring, or one status read two ways (#76, #246). Exit codes
that disagree with the table in `docs/reference/cli.md`. A partial run reported as
complete. A retry wrapper that a call path bypasses. Errors thrown after a write, so
the retry duplicates it. Aggregated failures that lose the first cause.

**Resource lifecycle and memory leaks.** Streams not destroyed on error or abort. An
`AbortSignal` that stops at a layer boundary, so a cancelled run keeps downloading.
Listeners added per request and never removed. Whole-file buffering where streaming is
expected (multi-hundred-MB drive files, large attachments). Key material and tenant
contexts not destroyed on an error path. Timers that keep the process alive. Temporary
files left behind.

**Data consistency and integrity.** A backup that reports success while losing data,
the worst class Atlas has. A manifest written after a failed blob write (#190). An item
dropped with only a log line. Verify checking that stored data decrypts but not that a
listing was complete. Checksums computed over the wrong bytes. Snapshot resolution that
finds the wrong snapshot, or none (#168). Dedup keys that collide.

**Boundary conditions.** Empty mailbox, empty drive, zero-byte file, one item, exactly
one page. Chunk and part boundaries (4 MiB, upload fragment sizes, S3 multipart
minimum). Unicode, long, or reserved file and folder names on restore and save. Dates
at DST changes and time zones on calendar items. `--before` cut-offs at the boundary
instant. Maximum counts in `$batch` (20), `$top`, and Graph paging limits.

**State machine correctness.** Delta cursors: when one is stored, when it is
discarded, what happens after a 410 `syncStateNotFound`. Checkpoints written before
the work they cover is durable. Resume after SIGKILL repeating or skipping work. Run
leases not released on every exit path. Incremental runs that misclassify a change
(moved versus deleted versus renamed). States that can be entered twice, or never
left.

**Implicit architectural assumptions.** Things the code assumes Graph or S3 always
does: ordering of delta pages, uniqueness of ids across folders, a field always being
present, `@odata.nextLink` never repeating. Port contracts an adapter quietly narrows.
The twin doing the same thing differently. CLI and SDK disagreeing on validation or
defaults (#1053, #1055, #1059 are the shape). A layering rule broken in a way that
matters at runtime, not only in style.

**Security and tenant isolation.** Tenant data reaching logs, reports, error messages,
or progress output (#174, #175). A cross-tenant or cross-mailbox restore target that
resolves to the wrong place. Key material lifetime and DEK handling. Path traversal or
unsafe names when save writes local files. Object Lock and retention not honoured on
copy or prune. Credentials read from the wrong source or printed by a diagnostic.

## Asking for a live experiment

The orchestrator can run these tools for you, serially, against the test tenant with
storage on a throwaway local MinIO. Ask for the one whose output would move your
candidate's confidence. Read its SKILL.md to phrase the request precisely, but do not
run it.

| Question                                                             | Tool              |
| -------------------------------------------------------------------- | ----------------- |
| What does Atlas send, how many calls, which errors and 429s?         | `graph-tap`       |
| Does it survive faults, retry safely, stay complete, exit correctly? | `outagesoft-365`  |
| Where does CPU go, does a path scale badly with input size?          | `atlas-perf`      |
| Teams pacing, checkpoints, kill and resume at scale, no tenant       | `teams-scale-rig` |

The roll's `live` block is the default experiment. Use it unless your candidate needs
another. Say whether the command writes to Microsoft 365 (restore, restore-version):
those need the user's approval and may not run.

## What to return

Return only this, as your final message. Never include real tenant identifiers; the
substitution table in `.claude/skills/write-issue/SKILL.md` applies to everything you
write.

```yaml
roll: { strategy: <name>, sub_seed: <n>, package: <pkg>, operation: <op> }
path_taken: <two or three lines: which files you read, in what order, where the trail led>
candidates:
  - title: <outcome-first title, as write-issue would phrase it>
    confidence: high | medium | low
    impact_class: <one from "What matters in Atlas" in triage-finding, or "none">
    observed: <what the code or test shows>
    verified: <what you proved, and how>
    suspected: <what you believe but have not proved, or "nothing">
    evidence: [<repo-relative path:line>, ...]
    twin: <same | only this side | diverge | no twin> , <one line>
    duplicates_checked: <search terms used; matching issue numbers and why they do or do not cover it>
    scratch_test: |
      <the test you wrote and its result, or "none">
    live_experiment:
      tool: <graph-tap | outagesoft-365 | atlas-perf | teams-scale-rig | none>
      command: <workload and operation, profile, faults, seed>
      writes_to_m365: <true | false>
      expect_if_defect: <what the output will show if you are right>
passing_notes: [<one line each, outside your strategy>]
dead_ends: [<one line each: what you checked and ruled out>]
```

Report at most three candidates, best first. Zero is an acceptable answer. Never
report a root cause you have not verified as verified.

Before returning, confirm `git status --porcelain` shows nothing of yours, and that
your scratch test file is gone.

Prose you write takes no em dash and no `--` as punctuation. Nothing you write names
an assistant or model as its author.
