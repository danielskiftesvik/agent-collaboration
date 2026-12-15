# Brief, part 2: revise your report, then agree on one final report

You wrote one of the first-round reports in `{{DIR}}/`. {{OWNER_CAP}} now wants two things from {{N_WORD}} of you, the sessions on {{HARNESS_LIST}}:

1. Each of you revises its own report in the light of all the others.
2. You then agree, in one shared conversation, on a single final report and its recommendations.

{{BRIEF_PARA}} One of its rules is lifted: you now read the other reports.

{{OWNER_CAP}} wants the best result, fairly quickly. Aim at about 25 minutes for step 1, about 5 minutes for a turn in step 2, and about 15 for the first draft. Never save time by adopting a claim you did not check.

## Who you are

{{AGENT_TABLE}}

Speaking order in step 2: {{ORDER}}. The penholder of the final report is `{{PEN}}`: only the penholder edits it, and only inside its own turn.

## Ground rules, both steps

1. **Write only in `{{DIR}}/`:** your `-v2.md`, your notes file, your turn files, and for the penholder the final report. Never edit a first-round report (your own included), another agent's v2, or anything in `{{NAME}}/` except your own notes and turn files.
2. **Evidence over memory, and over majority.** The reports share their starting material, so several of them saying the same thing is weak evidence. Before you adopt a claim, open what it cites (`file:line`, a record id, a data file, a URL) and check that it says so. What you cannot check you may carry only when marked "unverified, from <report>". Say "none" or "all" only with the scope you searched.
3. **Hold your position where the evidence supports it.** Do not agree to be agreeable, and do not defend a point because it was yours. Change your mind only for evidence, and say which evidence changed it.
4. **Run on your own until the turn-keeper prints `DONE`.** {{OWNER_CAP}} is not watching your session. Ask nothing. Between your turns you wait only through the turn-keeper's `wait` command, as step 2 describes; you never stop to ask whether to go on. If something blocks you (a refused tool, a file you cannot read), write it down in your notes or your turn and go on with the rest.
5. Plain language, tables where a table is clearer, no filler.
{{CASE_RULES}}
## Step 1: revise your report (alone)

1. **List the first-round reports:** every file in the folder that matches `{{GLOB}}`, does not end in `-v2.md` and is not `{{FINAL}}`. {{COUNT}} A report whose author is not in the table above has no session behind it: read and check it like the others; nobody speaks or signs for it.
2. **Take the others one at a time.** Read the report in full. Before you open the next one, append to `{{NAME}}/notes-<your id>.md`, under the report's name:
   - **Missed:** findings, measurements, sources and recommendations your report lacks and that hold when you check the cited evidence yourself.
   - **Conflicts:** where it contradicts your report. Check at the source and write who is right and why.
   - **Rejected:** what you do not take, with one line of why.
   - **Errors:** wrong numbers, misread rules, citations that do not say what is claimed.

   The notes file is your memory if your context is compacted, so write it as you go.
3. **Write version 2.** Copy your report to the same name ending in `-v2.md` and edit the copy; do not rewrite what has not changed. Keep the sections the first brief required and their acceptance criteria. Change what the evidence now supports: findings, numbers, verdicts, and the ranking and size of your recommendations. Add, as the first section after the header:

   `## 0. What changed in v2`: a table with the columns *change*, *section*, *taken from* (which report) and *how you checked it*; then a short list, "Kept against the others", of positions you hold although other reports disagree, each with its reason.
4. **Record it:** `node {{TURN}} revised <your id> <full path to your -v2.md>`
5. Go straight on to step 2.

## Step 2: agree on the final report (one conversation, in turns)

A small script, the turn-keeper, keeps the order and the record. You call it yourself:

```
node {{TURN}} wait <your id>
node {{TURN}} post <your id> <file with your turn text>
```

- **`wait`** blocks for up to four minutes and then prints one of three things. `NOT YET`: run the same command again at once, as many times as it takes. `YOUR TURN`: it tells you exactly what this turn is for and shows everything said since your last turn. `DONE`: the run is closed.
- **How to wait.** If your harness can run a shell command in the background and wake you when it exits (Claude Code: `run_in_background`), run `wait <your id> --max 3600` that way and do nothing until it returns. Otherwise run `wait` in the foreground with a tool time limit of five minutes (`timeout_ms: 300000` in Codex, `timeout: 300000` in OpenCode, whose default of two minutes is too short), and repeat it on `NOT YET`. In OpenCode, do not run it in the background: a background command is stopped when its time limit runs out. If your tool cannot run a command that long, add `--max <seconds>` with a value under its limit.
- **On `YOUR TURN`:** do what it says, write your turn text to the file it names, run `post`, then run `wait` again. `post` refuses a turn that is out of order.
- The conversation is `{{NAME}}/discussion.md`. Only the turn-keeper writes it. {{OWNER_CAP}} may add a line there; treat it as an instruction from the person you work for.

**How a turn is written**

- Number your points, and refer to others' points by agent, round and number, for example "{{PEN}} r2 #3". Keep a turn under about 600 words unless evidence needs more.
- A disputed fact is settled at the source, now: run the read-only command or open the file, and post the command and the lines that decide it.
- A line that says only `SIGN-OFF` means you would put your name to the draft exactly as it stands. The turn-keeper binds it to the draft's checksum, so a sign-off lapses when the draft changes.
- An objection gets one answer. If the objector repeats it after that, it is printed under "Disagreements that remain" in the objector's own words, and nobody argues it a third time.
- Only the penholder edits the draft, between its `YOUR TURN` and its `post`. A change made at any other time is undone by the turn-keeper.

**How it ends.** The run closes as soon as everyone has signed the same draft. The draft can change for at most {{MAX_ROUNDS}} rounds; after that the others confirm or decline in one line each, and the run closes with whatever disagreement is left printed in the report.

## The final report

File: `{{FINAL_PATH}}`, written by the penholder. It is for {{OWNER}}, who decides. It must stand on its own and be short enough to read in one sitting (a guide: under 500 lines); it points to the revised reports, by name and section, for detail. It is not the reports joined together.

{{STRUCTURE}}

Where your estimates of an effect differ, print the range and say why they differ. Do not average them.

## When the turn-keeper prints DONE

Reply to {{OWNER}} with the final report's path, the result line, and in at most five lines anything you still disagree with. Then stop.
