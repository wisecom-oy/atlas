---
name: bughunt
description: >-
  Hunt for real defects in Atlas from a random, replayable starting point. Rolls
  a seed that shuffles eight investigation strategies and deals each one a
  package, an operation, and entry files, runs one hunter subagent per strategy
  in parallel, verifies their candidates live against the test tenant with
  graph-tap, outagesoft-365, atlas-perf, and the Teams scale rig, then triages
  every finding and drafts issues for one approval pass.
when_to_use: >-
  Use when the user asks for a bug hunt, a bughunt, to "go find bugs", hunt for
  defects, run a seeded or randomised audit, or replay a hunt from its seed. It
  starts eight subagents and live tenant runs, so never start it unprompted.
argument-hint: '[--seed <n>]'
---

# Bug Hunt

A model asked to "find bugs" reads the same well-known files and finds the same
things every time. This skill takes that choice away: a seed from the OS random
source decides the strategy order and where each strategy starts. The same seed on
the same commit replays the same hunt, so any finding can be traced back to the
roll that produced it.

```bash
node .claude/skills/bughunt/roll.mjs                 # fresh seed
node .claude/skills/bughunt/roll.mjs --seed <n>      # replay (pass the user's --seed through)
node .claude/skills/bughunt/roll.mjs --json          # what the hunters receive
```

Each strategy gets its own sub-seed, a package dealt without replacement, an
operation that workload's CLI offers, three entry files sampled from `git ls-files`,
the package's twin, and a live plan: workload, `outagesoft-365` profile, and a fault
seed derived from the sub-seed.

The flow is four phases: **roll, hunt in parallel, verify live one run at a time,
triage and draft**. Nothing is filed until the user approves the batch.

## Rules of the roll

- **Never pick the seed yourself** and never re-roll because a roll looks dull. The
  seed comes from `roll.mjs`, or from the user when they replay.
- **Never reorder, drop, or swap** a strategy, package, or entry file. An honest
  empty result is coverage, not failure.
- **Hunters never see earlier hunts.** Do not pass them anything from `.local/`.
  Duplicates are caught by `gh issue list --state all`, not by memory of past runs.
- **Record the seed everywhere**: in the summary, in every draft's closing line, and
  as the base for every `outagesoft-365 --seed`.

## Phase 0: Prepare

```bash
git status --porcelain                   # must be empty; stop and ask if not
pnpm run build                           # once; hunters and live runs share dist/
git check-ignore -q .local/bughunt || echo '/.local/' >> .git/info/exclude
SEED=$(node .claude/skills/bughunt/roll.mjs --json | node -pe 'JSON.parse(require("fs").readFileSync(0)).seed')
HUNT=.local/bughunt/$SEED && mkdir -p "$HUNT/issues" "$HUNT/comments"
node .claude/skills/bughunt/roll.mjs --seed "$SEED" --json > "$HUNT/roll.json"
node .claude/skills/bughunt/roll.mjs --seed "$SEED"
```

When replaying, set `SEED` from the user's `--seed` instead of drawing one. If
`roll.json`'s commit differs from the commit the seed was first rolled on, the entry
files can differ: say so.

Show the user the printed roll before spawning hunters. `.local/` must stay out of
Git: `.git/info/exclude` is local to the clone, never `.gitignore`.

## Phase 1: Hunt in parallel

Spawn all eight hunters **in one message** with the Agent tool (general-purpose),
and wait for all of them. Each prompt is exactly:

```
Read .claude/skills/bughunt/hunter.md and follow it exactly.
Hunt seed <SEED>, commit <commit>. Your roll:
<that strategy's object from roll.json, verbatim>
Commits, issues, comments, and anything else you write carry no assistant or model
attribution, per .claude/CLAUDE.md.
```

Add nothing else. No hints about where bugs might be, no lists of known issues, no
summary of earlier hunts. Anything you add steers the hunt back to familiar ground.

When they return, run `git status --porcelain`. Any `bughunt-*.test.ts` left behind
is deleted; any other change is reported to the user and reverted only with their
agreement.

## Phase 2: Gather

Read the eight reports. Merge candidates that share a root cause across hunters
into one, keeping every strategy that reached it. Two hunters arriving at the same
code from different rolls is strong evidence. Collect `passing_notes` separately;
they are leads, not findings, and are only promoted if a live run or a quick read
confirms them.

Then build the live queue:

1. Every candidate's `live_experiment` that is not `none`.
2. Every strategy's rolled `live` plan, run once as exploration even with no
   candidate. A non-PASS verdict from it becomes a new candidate.

Deduplicate the queue: plans sharing a workload share one baseline.

## Phase 3: Verify live, one run at a time

Live runs execute **serially, never in parallel**, against the tenant in `.env` with
storage on a throwaway MinIO. Parallel runs share the tenant's Graph budget and
would produce throttling the hunt itself caused.

### What may run without asking

| Runs freely                                                                                                                             | Needs the user's approval first                                              |
| --------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `backup`, incremental `backup`, `verify`, `list`, `status`, `save` (to `$HUNT/save/`), `delete` and `prune` against the throwaway MinIO | `restore`, `restore-version`, and anything else that writes to Microsoft 365 |
| every `outagesoft-365` profile on those commands                                                                                        | `graph-tap --bodies`, which records mail and file content                    |
| `graph-tap`, `atlas-perf`, `teams-scale-rig`                                                                                            | any command whose storage is not the hunt's MinIO                            |

Collect every write experiment and ask once, listing each with its workload,
target, and fault profile; run only the ones approved. Never run a write under a
profile containing `lost_response` without saying that a retry can duplicate the
write in the tenant.

### Set up storage and identities

```bash
IMAGE=$(sed -n 's/^ *image: *//p' docker/docker-compose.minio.yml | head -1)
docker image inspect "$IMAGE" >/dev/null 2>&1 || docker build -t "$IMAGE" docker/minio
PORT=$(node -e "const s=require('net').createServer().listen(0,'127.0.0.1',()=>{console.log(s.address().port);s.close()})")
(umask 077
 printf 'MINIO_ROOT_USER=bughunt\nMINIO_ROOT_PASSWORD=%s\n' "$(openssl rand -hex 32)" > "$HUNT/minio.env"
 . "$HUNT/minio.env"
 printf 'ATLAS_S3_ENDPOINT=http://127.0.0.1:%s\nATLAS_S3_ACCESS_KEY=%s\nATLAS_S3_SECRET_KEY=%s\n' \
   "$PORT" "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD" > "$HUNT/storage.env")
docker run -d --rm --name "atlas-bughunt-$SEED" --env-file "$HUNT/minio.env" \
  -p "127.0.0.1:$PORT:9000" --tmpfs /data "$IMAGE" server /data
```

Every live command sources `storage.env` in the same shell. Exported variables
override `.env` (see "Sources and precedence" in `docs/configuration.md`), so the
tenant comes from `.env` and storage from the hunt:

```bash
( set -a; . "$HUNT/storage.env"; set +a; exec <command> )
```

Check it once with `atlas storage-check` under that prefix: `Reachable: yes` is the
signal. It reports `not-ready` and exits `1` until the first backup creates the
bucket, which is expected. Before any `delete` or `prune`, confirm the shell sourced
`storage.env` and its endpoint is `127.0.0.1`. Never print either env file.

Test identities come from `E2E_MAILBOX`, `E2E_ONEDRIVE_OWNER`, `E2E_SHAREPOINT_SITE`,
and `E2E_TEAM_ID` when they are exported (see `e2e/README.md`). Otherwise ask the
user once for the set, and use only those.

### Run each experiment

Read the tool's own skill before its first use in a hunt, and follow its safety
rules and `doctor` step: `skill://outagesoft-365`, `skill://graph-tap`,
`skill://atlas-perf`. The Teams rig is documented in
`docs/development/teams-scale-rig.md`.

| Rolled `fault_profile` | `outagesoft-365` arguments              |
| ---------------------- | --------------------------------------- |
| `outage`               | `--profile outage --service <workload>` |
| `identity-outage`      | `--outage identity:0s:1m`               |
| any other              | `--profile <fault_profile>`             |

Always pass `--seed <fault_seed>` from the roll, so the fault plan is part of the
replay.

| Operation                          | How to stage it                                                                            |
| ---------------------------------- | ------------------------------------------------------------------------------------------ |
| `backup`                           | passthrough baseline, then the faulted run, then `compare`                                 |
| `incremental-backup`               | passthrough full backup, then a second backup under faults on the same store               |
| `verify`, `list`, `status`, `save` | passthrough backup to create a snapshot, then the operation under faults                   |
| `delete`, `prune`                  | two passthrough backups, then the operation under faults, then `verify` what should remain |
| `restore`, `restore-version`       | passthrough backup, then the approved restore under faults into the approved target        |

Afterwards, run `verify` on what the faulted run left, and check the exit code
against the table in `docs/reference/cli.md`. A wrong exit code is a finding.

`graph-tap` and `outagesoft-365` must not wrap the same run. Use graph-tap on a
passthrough run when the question is request volume or shape.

### Budget and weather

Outlook, Calendar, and Contacts share one Exchange budget per mailbox, about 10,000
requests per 10 minutes. Interleave mailbox runs with drive and Teams runs, and keep
test identities small. A `429 ApplicationThrottled` on an unfaulted run right after
another mailbox run is weather, not a finding. Stop the live phase and tell the user
if real throttling makes results unreadable.

## Phase 4: Triage and draft

Run every candidate through `skill://triage-finding`. A hunt has no branch in
progress, so its `CURRENT TASK` outcome does not apply: a small fix is still
`RECORD`, with the fix sketched in the draft. `INVESTIGATE` gets one more cheap
check now, then a final outcome.

For each outcome:

| Outcome     | Write                                                                                |
| ----------- | ------------------------------------------------------------------------------------ |
| `RECORD`    | `$HUNT/issues/NN-<slug>.md`, following `skill://write-issue` in full, scrub included |
| `DUPLICATE` | `$HUNT/comments/<issue>-<slug>.md`, following `skill://write-comment`                |
| `IGNORE`    | one line in the summary saying why                                                   |

End each draft with the line triage-finding asks for, naming the hunt:

> Found during a seeded bug hunt (seed `<SEED>`, strategy "<strategy>").

The seed and strategy are safe to publish. Live run directories, journals, and
captures are not: quote verdicts, counts, status codes, and shapes only, scrubbed
per the write-issue table.

### Present the batch

Write the summary table below to `$HUNT/summary.md`, with each strategy's
`path_taken` and `dead_ends` under it and the live runs listed by tool, profile,
fault seed, and verdicts. Show the user the summary table, then every draft in full, then ask which to file
(one multi-select question). File only the approved ones, with `--body-file` and the
labels triage-finding chose. Post approved comments the same way.

```
Hunt <SEED> on <commit>: 8 strategies, <n> candidates, <m> live runs

#  Strategy                         Package      Outcome     Draft
1  Resource lifecycle and memory…   sdk          RECORD      issues/01-sdk-dispose-leaks-signal.md
2  Boundary conditions              drive        IGNORE      ponytail ceiling not crossed
3  Error propagation and recovery   cli          DUPLICATE   comments/1055-exit-code-on-partial.md
4  State machine correctness        contacts     (none)      dead ends: delta 410 path, lease release
…
```

## Phase 5: Clean up

```bash
docker rm -f "atlas-bughunt-$SEED"
rm -f "$HUNT/minio.env" "$HUNT/storage.env"
rm -rf "$HUNT/save"
git status --porcelain                   # must be empty again
```

The roll, the drafts, and `summary.md` stay in `$HUNT` for the user. Tool run
directories stay in their own ignored folders (`.outagesoft-365/`, `.graph-tap/`,
`.perf-output/`) and are never copied into `.local/`.

Report back in a few lines: the seed, how to replay it, the counts, what was filed
with links, and anything left for the user to decide.

## House style

Drafts, comments, and summaries take no em dash and no `--` as punctuation, and name
no assistant or model as author, per `.claude/CLAUDE.md`.
