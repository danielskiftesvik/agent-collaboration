# Changelog

## 0.15.2 - 2026-12-27

- **The idle guard no longer reads the whole watched tree every second.** On a large
  checkout that look cost about a quarter of a processor core for each running
  worker. It now looks once at the start and then every 30 seconds, as a slow net
  under `fs.watch`; the check of the idle and hard limits still runs every second.
  Right before it calls a worker frozen it looks once more, so a quiet worker that
  wrote a file `fs.watch` missed is not killed. With `fs.watch` missing a change, a
  frozen worker can be noticed up to 30 seconds later than before.
- **A worker name that cannot be looked up now says why.** `runWithFallback` dropped
  the lookup error: with no other worker to run it returned `null`, and the caller
  died with "Cannot read properties of null (reading 'status')". It now throws the
  real error (for example `unknown worker "x"`, or a `defaults` entry that points at
  an unknown instance). When another worker runs instead, the result's `note` names
  the error, and `review-followup` prints that note as the other commands do. Which
  worker runs is unchanged.

## 0.15.1 - 2026-12-15

- **Roundtable: OpenCode takes part in both modes.** The orchestrated driver
  (`skills/roundtable/orchestrate.mjs`) gains an `opencode` harness: it starts a
  headless `opencode run --format json --auto` session in the reports folder,
  takes the session id from the NDJSON events, resumes with `--session <id>`,
  folds `effort` into the model reference (`provider/model#effort`; a plan with an
  effort but no model is refused), and treats an `error` event as a failed step
  even when OpenCode exits 0. In open-sessions mode the generated `PROMPT.md` now
  tells an OpenCode session to run `wait` in the foreground with `timeout: 300000`
  (OpenCode 2's default of two minutes is shorter than `wait`'s four) and not in
  the background, where its time limit stops the command. Verified with live
  OpenCode 2.5.1 sessions in both modes.

## 0.15.0 - 2026-12-10

- **New skill: `roundtable`.** Two to eight sessions on any mix of harnesses,
  each the author of one report from the same brief, first revise their own
  report against all the others and then agree on one final report in a single
  shared conversation, with no human passing messages. `skills/roundtable/roundtable.mjs
  init` sets up a run folder beside the reports: a generated `PROMPT.md` (one
  line to paste into every session) and a copy of the script as `turn.mjs`,
  which the sessions call themselves (`revised`, `wait`, `post`). The script
  keeps the speaking order, binds a sign-off to the draft's checksum, undoes a
  draft edit made by anyone but the penholder, and closes the run when everyone
  has signed the same text or the round cap is reached; `RESULT.md` records who
  signed. `say` adds a line every session reads, `status` shows where the run
  stands, and `watch` blocks until it closes or a session stops moving. No
  dependencies beyond Node 20. The sessions must share one machine and folder.
  `skills/roundtable/orchestrate.mjs run <plan.json>` runs the whole process from
  one driver session with headless `claude`, `codex` and `agy` sessions: first
  reports in parallel, the revision, and the conversation, with the driver
  passing the turns. A stopped run continues from where it stopped.

## 0.14.0 - 2026-11-04

- **OpenCode 2 support.** The `opencode` worker/reviewer adapter and the OpenCode
  plugin are ported to OpenCode 2.x (verified against 2.2.5). OpenCode 1.x is no
  longer supported. Three V2 breaking changes mattered:
  - `opencode run --dir=<workspace>` is gone and fails with `Unrecognized flag:
    --dir`, which had broken **every** opencode dispatch. The workspace is already
    the worker's `cwd`, so the flag is simply dropped.
  - `--variant` is gone; reasoning effort is folded into the model reference
    (`--model provider/model#variant`). `AGENT_COLLAB_OPENCODE_VARIANT` and
    `.agent-collab.json` `effort` pins now compose that reference. An explicit
    `#variant` on the model wins; an effort pin with no model is ignored with a
    one-time warning, because V2 cannot express "default model at effort".
  - V1 plugin objects do not load in V2 (`PluginModule.LoadError: Plugin must
    export a default definition with an id and an effect or setup function`).
    `.opencode/plugins/agent-collaboration.js` now default-exports `{ id, setup }`:
    `ctx.skill.transform` registers this package's `skills/*/SKILL.md`, and
    `ctx.command.transform` registers `/agent-collab/<name>` for the companion
    command set. `package.json` exposes `exports["."]`; the V1 `exports["./tui"]`
    target is removed and `.opencode/package.json` depends on `@opencode/plugin@2`.
  - Driver detection recognizes `OPENCODE_SESSION_ID`. V2 no longer exports
    `OPENCODE_SESSION`, so detection silently fell back to `claude`.
- Step telemetry sums `input + output + reasoning` when `tokens.total` is absent
  (OpenCode 2 dropped it), and `probe()` unwraps the `opencode v2.2.5` banner.
- Docs use `opencode plugin add` / `opencode plugin update` instead of the V1
  `opencode plugin "<spec>" -g` install syntax.
- **Codex telemetry now resolves after a repair attempt.** A review that needed
  a second attempt (the repair runs on its own thread) used to record
  `resolvedModel` and `effort` as null, because telemetry bound only when the
  job directory held exactly one companion record. It now binds to the one
  record naming the thread the result came from (completed, with a turn id) and
  reads that turn's `turn_context` as before. Every other attempt that completed
  a turn must have used the same model, and its turn must be readable; a model
  disagreement, an unreadable attempt, several records for the thread, no record
  for it, or any unreadable job record still yields null. A repair that resumes
  the SAME thread leaves two records for it and still records null. The model is
  never taken from the CLI envelope, config or a pin.

## 0.13.5 - 2026-10-21

- **Review a commit that has already landed with `--commit` (#12).**
  `review`, `adversarial-review` and `review-followup` accept
  `--commit <sha>` (that commit against its first parent) or
  `--commit <a>..<b>` (a range). The reviewer's worktree is created at the
  parent (or `<a>`) and the commit's tree is staged over it, so `git diff HEAD`
  shows exactly that change, deletions included. Refs are pinned to SHAs once
  per command, so dual-review legs, fallback attempts and `--background` runs
  all review the same commits even if the named ref moves mid-run. The brief
  becomes optional focus text, and the job records
  `reviewContext.commit: {base, tip}`. Refused: an empty `--commit`, root
  commits, symmetric (`a...b`) or open-ended ranges, and combinations with
  `--surface` or `--base`. So is `--commit` on `delegate`. `review-followup`
  now forwards `--base`, as `review` does.
- **The diff surface no longer stages an empty review.** Pasting a commit that
  `HEAD` already contains used to fail in one of two ways. If the commit
  deleted a file, it failed with `does not exist in index`. If it only modified
  or added files, `git apply --3way` "succeeded" as a no-op: the reviewer was
  told the change was applied and saw an empty diff. Both cases now fail closed
  with `already contained in HEAD`. Every diff-surface refusal points to
  `--commit <sha>`.

## 0.13.4 - 2026-10-21

- **The preflight worktree cap counts only the companion's own worktrees
  (#11).** `preflight.maxWorktrees` used to count every linked worktree. A
  review run from board-runner's detached review-base checkout, alongside two
  PBI worktrees, was blocked at `3/3` before the companion had created
  anything. The cap now counts only job worktrees under
  `agent-collaboration-worktrees/<repo key>/`, whichever harness TMPDIR or
  checkout created them (including submodule and separate-git-dir layouts). A
  refusal now lists the worktrees it counted and the config file that set the
  cap. `checkPreflight` returns the counted paths as `companionWorktrees`.
- **Preflight limits come from the main checkout.** They are read from the
  main checkout's `.agent-collab.json`, falling back to the nearest one above
  the cwd. A review from an older detached checkout no longer uses the cap that
  checkout happened to commit.

## 0.13.3 - 2026-10-13

- **Codex jobs record the model and effort of the turn that actually ran,
  for single-attempt jobs.** `resolvedModel` and `workerTelemetry.effort`
  (with `threadId` and `turnId`) are read from the turn's `turn_context`
  record in the Codex rollout
  (`$CODEX_HOME/sessions/YYYY/MM/DD/rollout-*-<threadId>.jsonl`), bound
  through the companion's job record under the job's `artifactDir`. They bind
  only when `artifactDir` holds exactly one companion job record, completed,
  for the envelope's thread: any repair attempt or sibling job gives null, so
  no turn is ever chosen by wall-clock order. Model and effort claimed by the
  `task --json` envelope are never trusted. `runWorkerSync` passes
  `artifactDir` and the spawn env to `parseOutput`.
- **A repair attempt never inherits an earlier attempt's model or effort.**
  Telemetry is per attempt: dispatch records the final attempt's telemetry
  only, so an attempt that cannot be attributed clears what an earlier one
  reported. Every codex output path (envelope, `output` form, plain text)
  returns explicit telemetry, null when unresolved.
- **The telemetry scan fails closed and is bounded.** An unreadable
  directory (or one listed a moment earlier that has vanished), a malformed
  or oversized job file, a malformed, truncated or incomplete `turn_context`
  record, a non-unique rollout, or a rollout whose real path leaves the
  (real) sessions root gives null; a symlinked `sessions` directory still
  works. `turn_context` records are recognised regardless of JSON whitespace
  or key order. Rollouts are streamed in 1 MiB chunks holding at most one
  line of up to 1 MiB; files over 1 GiB are refused before any read.

## 0.13.2 - 2026-10-13

- **Critical review findings must name a reachable scenario.** A finding whose
  severity is (or normalizes to) `critical` now needs a non-blank
  `reachable_scenario` string (who, on what device or tooling run, does what,
  and what goes wrong); without it the review is schema-invalid
  (`resultValid: false`). Downstream merge gates read only this field, so a
  scenario written only in the body no longer counts. Every reviewer contract
  and the dispatch fallback ask for it, `normalizeReviewArtifact` trims it, and
  `mergeReviews` keeps it when a leg escalates a finding to critical.
- **Repair re-prompts name the validation errors.** A schema-invalid result is
  re-prompted with its error lines (up to 20), on both the resumed-thread and
  fresh re-send paths, so a reviewer is told which finding lacks a field.

## 0.13.1 - 2026-08-29

- **Launch no longer parks on janitor I/O or sibling probes (#1548).**
  `delegate`/`review`/`setup` used to run `collectGarbage` synchronously, then
  `runWithFallback` probed every adapter via unbounded `spawnSync` even with
  `--no-fallback`. A hung `probe()` or `git worktree remove` left the parent at
  ~0% CPU with no `tasks/<uuid>/` dir. Now:
  - Launch GC is detached (`AGENT_COLLAB_LAUNCH_GC=sync|off` to override).
  - `--no-fallback` / empty `fallbackKinds` with an explicit worker skips
    `runSetup()`, then bound-probes only that worker so a hung `--version`
    fails in ~15s instead of the 4h worker budget.
  - Control-plane `run()` gets a 15s default timeout (`AGENT_COLLAB_CMD_TIMEOUT_MS`;
    `0` disables). Idle-guarded workers keep the role-sized hard timeout.
  - `git worktree add/remove/prune` and `listWorktrees` use that deadline.
  - GC unlinks out-of-root symlinks without following them into a live tree.
  - Stderr `agent-collab <iso> …` lines log before task registration.

## 0.13.0 - 2026-08-23

- **DeepSeek Harness (`dsh`) is a full citizen.** Driver, worker, and reviewer.
  Always explicit (`explicitOnly`) — `recommend` will not auto-select it.
  Workers run `dsh --profile headless` with `DSH_PERMISSION_MODE=danger-full-access`
  so headless cannot block on an approval prompt. Isolation is the worktree +
  breach detection (there is no grok-style read-only `plan` mode).
- **Native Cordis plugin.** `dsh plugin --profile web add` installs `/ac`, which
  forwards to the companion with `--driver dsh`. Detection keys off
  `DSH_PLUGIN_ROOT` only (`DSH_HOME` is install-time, not a driver signal).
- Cheap live probe coverage when `dsh` is on PATH; the spendy doctor cycle is
  opt-in via `AGENT_COLLAB_LIVE_DSH=1` (`test/dsh-live.test.mjs`).

## 0.12.4 - 2026-08-21

- **OpenCode same-session continue after null turn.** On a detected null turn,
  dispatch makes one `run --session <id>` nudge (session id from telemetry;
  never bare `--continue`) before failing as `empty-output`.
- **Soft quiet warn (~45s).** `status`/`health` report `quiet: true` /
  `state: "quiet"` when a live worker has no progress for
  `AGENT_COLLAB_QUIET_AFTER` seconds (default 45). Idle kill stays at 10 min.
  Drivers should poll `status <jobId> --json` and treat quiet as an early wedge.

## 0.12.3 - 2026-08-21

- **OpenCode null-turn detection.** A terminal `step_finish` with no answer text
  (e.g. `x-preview-f` `reason=unknown` + zero tokens after real tool calls) is
  now an adapter error with `workerTelemetry.nullTurn`, classified as
  `failureKind: empty-output` (fallback-eligible). OpenCode remains
  `explicitOnly`, so `runWithFallback` still will not auto-cascade away from it
  — use `--no-fallback` for locked seats, or an explicit multi-worker chain /
  driver-level retry for recovery. Previously these runs were `failed`/`other`
  and dumped raw NDJSON into the report (reviewers could look "completed").
  Raw-stdout fallback only applies when no NDJSON events parsed; mid-step text
  is salvaged.

## 0.12.2 - 2026-08-21

- **Soften breach remediation when shared-checkout dirt is disjoint from the job
  patch (#1098).** Containment still diffs the driver's shared checkout status over
  the job wall-clock window (not worker cwd / touchedFiles), so concurrent writers
  remain a hard `breach` by default. The error text and `result-handling` skill no
  longer lead with "inspect and revert them"; they require path attribution first.
  Process/writer attribution after exit is not cheap — this is the safer default
  message, not a full scoping rewrite. Opt-in `AGENT_COLLAB_BREACH_WARN_CONCURRENT=on`
  still downgrades ambiguous concurrent dirt to `breachWarning`.

## 0.12.1 - 2026-08-13

- **Fix grok false-positive `INCOMPLETE RUN` banner**: normalize `stopReason`
  before comparing so both CLI spellings (`EndTurn` and `end_turn`) count as a
  clean finish; keep `Cancelled` (and other non-end_turn reasons) as incomplete.
  Telemetry now also records `stopReasonNormalized`.

## 0.12.0 - 2026-08-12

- **New `cursor` harness** (driver + worker + reviewer) via the Cursor Agent CLI.
  Binary resolution never falls back to bare `agent` (Grok Build collision);
  prefers `AGENT_COLLAB_CURSOR_BIN` → `~/.cursor/bin/agent` → newest
  `~/.local/share/cursor-agent` installs → `cursor-agent`.
- Driver auto-detect: `CURSOR_AGENT` / `CURSOR_CONVERSATION_ID` (before Claude).
- `recommend` includes Cursor for SWE/refactor/plan/mechanical routes; review and
  second-opinion stay on calibrated reasoners (explicit `--worker cursor` still works).
- Codex workers forward `AGENT_COLLAB_CODEX_HOME` / ambient `CODEX_HOME` (e.g.
  `codex-business` / `~/.codex-business`) into the spawn env **and** cleanup.
- Curated `recommend` routes no longer escape their worker list via generic
  fallback (keeps Cursor out of auto review/second-opinion when preferred
  workers are down).
- Docs: `examples/CURSOR.md`, `skills/harness-prompting/references/cursor.md`.

## 0.11.0 - 2026-07-29

- **Per-harness concurrency slots with visible queueing**: background jobs
  acquire a per-harness+instance slot before running (grok default 1;
  `AGENT_COLLAB_MAX_CONCURRENT_<HARNESS>` overrides); waiting jobs show
  `status: queued` / `awaiting-slot` in run.log instead of dying opaquely.
  Dead-holder slots self-reclaim by pid. Grok's default of 1 is conservative —
  a 2026-07-29 experiment showed three same-home headless runs can overlap
  cleanly (sessions are per-cwd; `active_sessions` is a list, not a mutex);
  raise via env when auth is solid (2–3 is fine).
- **`GROK_HOME` joins the instance env allowlist**: a second authenticated grok
  home (one-time `GROK_HOME=~/.grok-worker grok login`, then a config.json
  instance) lifts the cap per-instance since slots are keyed by harness+instance.

## 0.10.1 - 2026-07-29

Driver-observability fixes from the 2026-07-29 prspctv parallel-batch retro
(18-finding ledger: prspctv docs/reports/2026-07/2026-07-29-parallel-regime-retro.md):

- **Early-DOA detection**: `launchBackground` polls the detached child once
  (~750ms); instantly-dead child + empty `run.log` now returns/records
  `status: failed, failureKind: spawn-died` instead of a forever-"running"
  job nobody hears from again (observed silent dispatch loss).
- **Start banner**: `run-job` writes a first-line banner to `run.log`, making
  "empty run.log after launch" a reliable death signature.
- **Queued-behind visibility**: launching while another background job of the
  same harness is active returns `queuedBehind: [ids]` + a note — grok's
  runtime serializes internally and a queued job was indistinguishable from a
  dead one.
- **Worker subtree tagging**: workers run with `AGENT_COLLAB_JOB_ID` /
  `AGENT_COLLAB_WORKER_HARNESS` in env so machine hygiene can positively
  identify companion-owned processes (name-based cleanup killed interactive
  sessions that looked identical in `ps`).
- **Truncated-report evidence**: an `⚠️ INCOMPLETE RUN` report now appends the
  runtime worktree's last commits + dirty files, so driver post-flight starts
  from facts instead of branch archaeology.

## 0.10.0 - 2026-07-28

- **Role-sized timeouts.** `defaultTimeoutMs(role)` now returns 20 min for `reviewer` (unchanged) and **4 h for `worker`**. The old single 20-min default was calibrated for a one-shot review — "a deep reasoner prints its JSON only at the END" — and was silently applied to implementers executing whole plans. Observed 2026-07-28: a write-worker was hard-killed at exactly 20 min (`exit 124`) partway through task 2 of 7, while healthy and committing correct work. `--timeout <s>` / `AGENT_COLLAB_TIMEOUT` still override both roles.
- **The free-tier model clamp (`MODEL_TIMEOUTS`, 3–5 min) is now reviewer-only.** It would otherwise clamp a `--worker` on a `*-free` model from 4 h to 5 min and guarantee a mid-task kill. The "fast or throttled" bet holds for a single review; for a worker it is both wrong and redundant, since a throttled implementer is caught sooner and more precisely by the idle guard.
- **New doctrine: the hard timeout is a backstop, not a schedule.** Three layers protect a run — driver supervision, the idle guard (no progress → `frozen`), then the hard timeout. Layer 3 should never fire on legitimate work; if it does, the task wanted splitting.
- **New `companion-runtime` section: "Supervising a running job."** The docs covered learning that a background job *finished* but nothing about watching one *run*. Adds outcome-signal supervision (commits, status, progress heartbeat) plus two field-observed traps: never test liveness by matching the worker CLI's name (`pgrep -f "grok --single"` matches *other drivers'* jobs, so a dead job reads as alive), and watch the worktree the worker actually writes to (a worker may use a driver-supplied worktree, leaving the runtime recording `patch: empty, commits: none` while real work sits on the branch).
- **`harness-prompting`: two clauses for long write-worker briefs** — "commit early and often" (a commit is the only artifact that reliably survives a kill) and "tell the worker what slow looks like on this machine" (so a worker queued behind a shared build lock doesn't conclude it is stuck and improvise).
- Diagnostics: a job's headline `status` can read `breach` while the real cause was the hard timeout (`exit 124` in `logs/*.stderr.log`), and `breach` can be tripped by a *different* concurrent agent writing into the shared checkout.

## 0.9.1 - 2026-07-25

- Grok worker fixes: keep only the final streaming segment as the answer; flag non-`end_turn` runs as incomplete; run implementers with `--permission-mode bypassPermissions` so headless shell/build/test tool calls are not cancelled on turn 1.
- Docs: how a driver learns a background job finished; drop stale acceptEdits note on the Grok adapter.

## 0.9.0 - 2026-07-25

- **Instance aliases** for multi-account / multi-binary harnesses: `~/.agent-collaboration/config.json` defines named identities (`codex-business` → `CODEX_HOME=~/.codex-business`, `claude-local` → alternate bin) and optional `defaults.codex` redirects. Jobs store `worker` (label) + `harness`; sandbox allows instance home dirs; missing defaults fail loud; fallback dedupes by harness family.

## 0.6.5 - 2026-07-16

- Add liveness-aware garbage collection on launches, cancellation, and dead-process refresh so terminal/crashed collaboration worktrees cannot accumulate indefinitely while live active jobs remain protected; fail closed on missing/corrupt state and converge terminal PID-reuse debris after a grace period.
- Cap terminal state history without evicting active jobs, preventing active worktrees from becoming untracked, and reconcile dead nonterminal records whose worktree is already missing.
- Add configurable 30-day artifact retention that scans task directories on disk and preserves active jobs, recent reports, and unapplied patches by default; bound launch-time recursive scans and add unbounded `gc --dry-run` plus explicit `--include-unapplied` cleanup.

## 0.6.2 - 2026-07-11

- Review provenance hardening (codex): explicit `head|working-tree|diff` surfaces with fail-closed ambiguity on dirty checkouts, safe working-tree snapshots, default result envelopes with warnings/telemetry, incomplete partial dual reviews (never "approved" on one family), stricter finding contracts (`critical` rank, needs-attention requires a finding, title-similarity dedup), focused `review-followup`, and optional repo-owned worktree/disk preflight limits.

## 0.6.1 - 2026-07-11

- Fix: `review --workers a,b` (dual review) was unreachable — the `--worker`-required guard fired first. Found by the first live dual-review run; the guard now accepts `--workers`, the native-route shortcut applies only to a single named worker, and dual mode rejects `--background` explicitly.

## 0.6.0 - 2026-07-11

- Named pin profiles: `.agent-collab.json` gains a `profiles` section; select per dispatch with `--profile <name>` on delegate/review/adversarial-review (precedence: env > profile > standing pin > harness default; unknown profiles warn and fall back, never silently).
- Dual cross-family review: `--workers a,b` fans one brief to multiple reviewers (sequential, no per-leg fallback) and merges artifacts — agreements deduped with `workers[]`/`agreement` tags, severity disagreements flagged, worst-of verdict, failed legs reported.

## 0.5.8 - 2026-07-11

- Repo-level standing model pins: tracked `.agent-collab.json` (per worker+role) now feeds codex (model+effort), claude, and agy model resolution below the env levers and above adapter defaults — the pinned reviewer instrument survives interactive sessions rewriting harness base configs and applies identically from every driver harness. Malformed pin files warn and behave as unpinned.

## 0.5.7 - 2026-07-11

- codex adapter: per-dispatch `--model`/`--effort` via `AGENT_COLLAB_CODEX_MODEL`/`AGENT_COLLAB_CODEX_EFFORT`, with reviewer-scoped defaults `_MODEL_REVIEW`/`_EFFORT_REVIEW` (generic wins; unset preserves prior behavior — base `~/.codex/config.toml` governs). Enables the Terra-standard / Sol-boundary review seat policy without hand-editing the user's config. Resume-repair never re-pins (the thread keeps its model).

## 0.5.6 - 2026-07-10

- Recover lost collaboration envelopes with lock-free `status/result --latest`, filterable by worker and role.
- Make status/result reads non-mutating by default; liveness updates now require `--refresh` or `--wait` and only touch selected jobs.
- Require artifact-first recovery in the collaboration skills before retrying a quiet or apparently blank review.

## 0.5.5 - 2026-07-09

- Persist per-attempt stdout/stderr and redacted command metadata, expose runtime/state paths, and add active/recent status filters for quieter Codex-driven Claude collaboration.
- Record review provenance (`baseRef`, dirty launch paths, diff-staging state) and classify empty-output runs as fallback-eligible.

## 0.5.4 - 2026-07-09

- Re-enable codex as a write-worker, keep it eligible in write-task routing, and document its slower/quiet-run caveats instead of treating it as reviewer-only.

## 0.5.3 - 2026-07-08

- Keep non-exempt real-checkout writes as hard `breach` by default; ambiguous concurrent-edit downgrade now requires explicit opt-in.
- Prevent stale status reads from attaching `stalled` metadata to jobs that already completed.
- Count nested file activity in the idle watchdog when `fs.watch` is unavailable, and steal stale state locks before the write timeout.

## 0.5.2 - 2026-07-07

- Keep healthy quiet codex reviews alive by watching `.codex` log/session activity and giving codex a wider idle budget.
- Treat unparsed reviewer prose as a completed report, normalize verdict synonyms, and ignore extra top-level review keys.
- Downgrade exempt real-checkout edits to `breachWarning` while preserving hard breaches for unsafe worker escapes.
- Mark codex reviewer-only for implementation routing; add visual/multimodal routing to agy.
- Refresh stale background jobs on status reads, harden state locking, add live fallback doctor coverage, and return apply paths/stat.
- Update collaborative-investigation guidance to gate on agreement/no unresolved high-severity objection instead of a numeric threshold.
