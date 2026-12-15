---
name: roundtable
description: Use when several agents or models have each written a report, plan, review or analysis from the same brief and their sessions should now cross-check each other and settle on one final version; when sessions on different harnesses (Claude Code, Codex, Antigravity, OpenCode, Grok Build) must talk to each other in one conversation without a human passing messages; or when asked for a consensus, mutual agreement, joint recommendation or reconciled final report from independent agent outputs.
---

# Roundtable

Several sessions, each the author of one report, first revise their own report against all the others and then agree on one final report in a single shared conversation. A turn-keeper script keeps the order, so nobody passes messages between them.

**Do not write your own protocol or script for this.** The scripts in this skill's folder are tested; a one-off is not, and building one costs more than the whole setup below.

There are two ways in. Pick by where the sessions are:

| Situation | Mode |
|---|---|
| Nothing has run yet: the user wants the whole process, from brief to final report | **Orchestrated** (below): you start and run headless sessions yourself |
| The reports exist and their authors' sessions are open in the user's terminals | **Open sessions** (further down): the user pastes one line into each |

## Orchestrated: from brief to final report

You run everything from this one session. The sessions are headless, so nobody can approve a prompt for them.

1. **Ask the user before anything runs.** In one round of questions:
   - The participants: for each one its harness (`claude`, `codex`, `agy`, `opencode`), model and effort. OpenCode takes a model as `provider/model`, and an effort only together with a model. Ask which account or seat only where a harness has more than one configured.
   - Which of them also take part in the agreement, and who holds the pen. A cheap model can add a report without slowing the conversation.
   - The folder the reports go in, the folders the sessions may read, what they must not touch or run, and the round cap (default 4).
2. **Write the brief and have the user approve it.** It states the task, the ground rules, the required sections with their acceptance criteria, and that claims cite their source. It is the only approval in the run. Do not start sessions on an unapproved brief.
3. **Write the plan** as JSON beside the brief (paths in full):

   ```json
   {"dir": "/work/backup-review/out", "brief": "/work/backup-review/brief.md", "prefix": "backup-review",
    "readDirs": ["/srv/shop-config"], "maxRounds": 4, "owner": "the user",
    "rules": "/work/backup-review/rules.md", "structure": "/work/backup-review/structure.md",
    "participants": [
     {"id": "codex", "harness": "codex", "model": "<model>", "effort": "high"},
     {"id": "flash", "harness": "agy", "model": "<model>", "agree": false},
     {"id": "kimi", "harness": "opencode", "model": "<provider>/<model>"},
     {"id": "claude", "harness": "claude", "model": "<model>", "effort": "high"}],
    "pen": "claude"}
   ```

   `rules`, `structure`, `readDirs`, `maxRounds`, `owner`, `pen`, `timeoutMinutes` (`report`, `revise`, `turn`) and a participant's `env` (for an account, such as `CODEX_HOME`) are optional. `rules` and `structure` are the two files of step 2 in the next section.
4. **Check it, and show the user the output:** `node <this skill's folder>/orchestrate.mjs check plan.json`. It lists every participant with its model and what keeps it inside the reports folder. Only Codex is held by a sandbox; the others are held by their permission mode and the prompt (OpenCode runs with `--auto`, which approves every permission its config does not deny). Say so.
5. **Run it in the background:** `node <this skill's folder>/orchestrate.mjs run plan.json`. It starts every participant alone on the brief, in parallel; sets up the conversation; resumes the agreeing sessions for their revision; then passes the turns itself until the run closes. It prints each step and ends with a `RESULT:` line.
6. **If it prints `STOPPED:`,** read the named log in `<dir>/driver/logs/`, fix the cause, and run the same command again. Finished steps are kept. A participant that wrote no report is left out and named at the end; tell the user.
7. **Report the result** as step 7 of the next section says.

## Open sessions: the user pastes one line

## When to use (either mode)

- Two to eight sessions each wrote a report from the same brief, and one agreed version is wanted.
- All sessions share one machine and the folder with the reports.

Not for: a second opinion before you start work (`collaborative-investigation`); a review of code or a diff (`review`); sessions on different machines with no shared folder, because a run is a folder of files.

You are the driver: you set the run up and report its result. You do not take part in it.

1. **Check the ground.**
   - Every first-round report is in one folder, or will be. Reports from closed sessions stay in: everyone reads them, nobody speaks for them. Count all of them for `--expect`.
   - Which sessions take part, and on which harness.
   - A pattern that matches the reports and nothing else in the folder: not the brief, not notes.
   - Who holds the pen (default: the last agent named). Take the session that writes most plainly; the others must sign the exact text.
2. **Carry the first brief over** in two small files:
   - *Rules for this case:* the brief's ground rules that still apply (read-only areas, rationed services, what must not be run), tightened where things have changed since. The prompt already covers writing only in the reports folder, evidence over majority, holding a position, and running until done.
   - *The final report's sections:* the brief's required sections cut down to what the decider needs. Keep "Disagreements that remain", "What none of us could verify" and "Corrections to the first-round reports". Leave the file out to get a general set.
3. **Set up the run.**

   ```bash
   node <this skill's folder>/roundtable.mjs init --dir /work/backup-review --glob 'backup-review-*.md' \
     --brief /work/backup-review/brief.md --expect 4 \
     --rules /work/backup-review/rules.md --structure /work/backup-review/structure.md \
     --agent "codex|OpenAI Codex CLI|backup-review-gpt.md" \
     --agent "agy|Antigravity CLI|backup-review-gemini.md" \
     --agent "opencode|OpenCode|backup-review-kimi.md" \
     --agent "claude|Claude Code|backup-review-claude.md" --pen claude
   ```

   File options take full paths. `--max-rounds` (default 4) is the number of rounds in which the draft may change: lower it to 3 when speed matters more than settling the last point. `init --help` lists the rest. It refuses rather than overwrite anything.
4. **Read the generated `PROMPT.md` in full, once.** Edit that copy if the case needs it. Once a session has started, change nothing in the run folder.
5. **Hand over.** Give the user the line `init` printed that starts with `Read`, to paste unchanged into every taking-part session, and tell them three things:
   - Paste only when every first-round report is in the folder.
   - A session may ask permission to run `node …/turn.mjs` or to write in the folder. Choose "always allow", or it asks again at every wait.
   - A session may stop instead of waiting. Typing `continue` in it resumes it.
   - An OpenCode session needs OpenCode 2 and runs `wait` in the foreground with a five-minute tool limit (the prompt says so). If it asks permission for the command, choose "always".
6. **Watch.** If your harness wakes you when a background command exits, run `node <run folder>/turn.mjs watch` in the background. It returns when the run closes, or when one session has held the turn for 30 minutes; then tell the user which session to nudge. Otherwise check `status` when asked.
7. **Report the result as `RESULT.md` states it.** "agreed by all" is agreement. "closed at the round cap" is not: name who did not sign and quote their reason. Read the final report's "Disagreements that remain" before you summarise it.

## Quick reference

| In the run folder | For | What it does |
|---|---|---|
| `node turn.mjs status` | anyone | phase, whose turn, who has signed the current draft |
| `node turn.mjs say "<text>"` | the user or you | adds a line every session reads at its next turn |
| `node turn.mjs watch` | you | blocks until the run closes or a session stops moving |
| `revised`, `wait`, `post` | the sessions | explained to them in `PROMPT.md` |

The run folder holds `PROMPT.md`, `discussion.md` (the conversation), `drafts/` (the draft after each round) and `RESULT.md`.

## What the script enforces

The prompt asks for these; the script does not depend on the asking.

- Speaking order: a post out of turn is refused.
- A sign-off is bound to the draft's checksum and lapses when the draft changes.
- Only the penholder edits the draft, and only in its own turn. Any other edit is undone and a copy kept.
- A revised report is a full copy of the first one with a "What changed in v2" section.
- The draft can change for a fixed number of rounds; then the others confirm or decline, and the run closes.

## Common mistakes

| Mistake | Instead |
|---|---|
| A pattern that also matches the brief or notes | Sessions count them as reports. Narrow `--glob`. |
| Taking part yourself, or writing "the agreement" from the conversation | The result is the sign-offs in `RESULT.md`, nothing else. |
| Dropping step 1 of the prompt to save time | Without independent revision the conversation follows whoever speaks first. |
| Counting reports that agree as proof | They share their sources. The cited source decides. |
| Editing `PROMPT.md` or `turn.mjs` during a run | Sessions are mid-turn on the old text. Use `say`. |
| Calling a run that closed at the cap a consensus | Report who did not sign, in their words. |
