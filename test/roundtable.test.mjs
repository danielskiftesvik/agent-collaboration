import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SKILL = fileURLToPath(new URL("../skills/roundtable/", import.meta.url));
const TOOL = path.join(SKILL, "roundtable.mjs");

function node(script, args, input) {
  const r = spawnSync(process.execPath, [script, ...args], { encoding: "utf8", input });
  return { code: r.status, out: r.stdout + r.stderr };
}

/** A reports folder with one first-round report per name, plus a brief the glob must not match. */
function reportsDir(names) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "ac-roundtable-")));
  fs.writeFileSync(path.join(dir, "brief.md"), "# Brief\n");
  for (const n of names) fs.writeFileSync(path.join(dir, `review-${n}.md`), `# Review by ${n}\n${"finding\n".repeat(40)}`);
  return dir;
}

/** init a run and return helpers bound to its turn.mjs. */
function setUp(names, extra = []) {
  const dir = reportsDir(names);
  const agents = names.flatMap((n) => ["--agent", `${n}|Harness ${n}|review-${n}.md`]);
  const init = node(TOOL, ["init", "--dir", dir, "--glob", "review-*.md", ...agents, ...extra]);
  const turn = path.join(dir, "roundtable", "turn.mjs");
  const t = (args, input) => node(turn, args, input);
  const writeV2 = (n) => {
    const v2 = path.join(dir, `review-${n}-v2.md`);
    fs.writeFileSync(v2, `## 0. What changed in v2\n${fs.readFileSync(path.join(dir, `review-${n}.md`), "utf8")}`);
    return v2;
  };
  const reviseAll = () => names.forEach((n) => assert.equal(t(["revised", n, writeV2(n)]).code, 0));
  /** Take the turn (the packet is what binds a sign-off to the draft) and post text. */
  const speak = (n, text) => {
    assert.match(t(["wait", n, "--max", "1"]).out, /^YOUR TURN/, `${n} should have the turn`);
    return t(["post", n, "-"], text);
  };
  return { dir, init, turn, t, writeV2, reviseAll, speak, final: path.join(dir, "final-report.md") };
}

test("init renders the prompt, copies the turn-keeper and prints the line to paste", () => {
  const r = setUp(["ann", "bob", "cy"], ["--pen", "ann", "--owner", "Kari", "--expect", "3"]);
  assert.equal(r.init.code, 0, r.init.out);
  const prompt = fs.readFileSync(path.join(r.dir, "roundtable", "PROMPT.md"), "utf8");
  assert.doesNotMatch(prompt, /\{\{/, "every placeholder is filled");
  assert.match(prompt, /Speaking order in step 2: `bob`, `cy`, `ann`/, "the penholder speaks last");
  assert.match(prompt, /Kari now wants two things from three of you/);
  assert.match(prompt, /There are 3: yours and 2 others/);
  assert.match(prompt, new RegExp(`node ${r.turn.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} wait <your id>`));
  assert.match(r.init.out, /Read .*PROMPT\.md and follow it from start to finish\./);
  assert.ok(fs.existsSync(r.turn));
});

test("init adds case rules and a custom final-report structure", () => {
  const dir = reportsDir(["a", "b"]);
  fs.writeFileSync(path.join(dir, "rules.txt"), "- Read-only on the servers.");
  fs.writeFileSync(path.join(dir, "structure.txt"), "1. **Verdict.** One line.");
  const r = node(TOOL, ["init", "--dir", dir, "--glob", "review-*.md", "--rules", path.join(dir, "rules.txt"),
    "--structure", path.join(dir, "structure.txt"), "--agent", "a|Claude Code|review-a.md", "--agent", "b|Codex|"]);
  assert.equal(r.code, 0, r.out);
  const prompt = fs.readFileSync(path.join(dir, "roundtable", "PROMPT.md"), "utf8");
  assert.match(prompt, /### Rules for this case[\s\S]*Read-only on the servers\./);
  assert.match(prompt, /1\. \*\*Verdict\.\*\* One line\./);
  assert.match(prompt, /\| `b` \| Codex \| the report you wrote in this session \|/);
});

test("init refuses bad input and never overwrites a run", () => {
  const dir = reportsDir(["a", "b"]);
  const base = ["init", "--dir", dir, "--glob", "review-*.md"];
  const two = ["--agent", "a|X|review-a.md", "--agent", "b|Y|review-b.md"];
  assert.match(node(TOOL, [...base, "--agent", "a|X|review-a.md"]).out, /two to eight agents/);
  assert.match(node(TOOL, [...base, "--agent", "a|X|nope.md", "--agent", "b|Y|"]).out, /Report nope\.md is not in/);
  assert.match(node(TOOL, [...base, ...two, "--pen", "zed"]).out, /--pen zed is not one of the agents/);
  assert.match(node(TOOL, [...base, ...two, "--max-rounds", "1"]).out, /--max-rounds takes 2 to 8/);
  assert.match(node(TOOL, ["init", "--dir", dir, ...two]).out, /init needs --dir, --glob/);
  assert.equal(fs.existsSync(path.join(dir, "roundtable")), false, "a refused init creates nothing");
  assert.equal(node(TOOL, [...base, ...two]).code, 0);
  const again = node(TOOL, [...base, ...two]);
  assert.equal(again.code, 2);
  assert.match(again.out, /A run is never overwritten/);
  assert.match(node(TOOL, ["status"]).out, /There is no run here/, "the skill's own copy is not a run");
});

test("a run in which everyone signs the same draft closes as agreed", () => {
  const r = setUp(["ann", "bob", "cy"]);
  assert.match(r.t(["wait", "ann", "--max", "1"]).out, /NOT STARTED/);
  assert.match(r.t(["post", "ann", "-"], "early").out, /has not started/);
  assert.match(r.t(["revised", "ann", r.writeV2("ann")]).out, /Still waiting for: bob, cy\./);
  assert.match(r.t(["wait", "ann", "--max", "1"]).out, /NOT YET: step 1 is still running/);
  r.t(["revised", "bob", r.writeV2("bob")]);
  assert.match(r.t(["revised", "cy", r.writeV2("cy")]).out, /Everyone is in: the conversation is open, ann speaks first/);

  const out = r.t(["post", "bob", "-"], "out of turn");
  assert.equal(out.code, 2);
  assert.match(out.out, /It is not your turn \(ann has it\)\. Nothing was posted\./);

  const first = r.t(["wait", "ann", "--max", "1"]).out;
  assert.match(first, /^YOUR TURN: round 1 of at most 4\. You are ann\./);
  assert.match(first, /review-bob-v2\.md[\s\S]*review-cy-v2\.md/, "round 1 lists the other revised reports");
  assert.match(r.t(["post", "ann", "-"], "1. my positions\nSIGN-OFF\n").out, /SIGN-OFF does not count: there is no draft yet/);
  r.speak("bob", "1. bob's positions");
  assert.equal(r.t(["say", "Rank by effect, not by effort."]).code, 0);

  const pen = r.t(["wait", "cy", "--max", "1"]).out;
  assert.match(pen, /You are cy \(penholder\)/);
  assert.match(pen, /bob's positions[\s\S]*The user · [\s\S]*Rank by effect, not by effort\./, "the penholder sees what was said");
  assert.match(r.t(["post", "cy", "-"], "positions").out, /there is no draft at/, "the penholder cannot post without a draft");
  fs.writeFileSync(r.final, "# Final, draft 1\n");
  assert.match(r.t(["post", "cy", "-"], "positions and draft\n\n**SIGN-OFF**\n").out, /cy SIGNED this draft/);

  assert.match(r.speak("ann", "1. objection: wrong number in section 2").out, /ann did not sign/);
  assert.match(r.speak("bob", "fine\nSIGN-OFF\n").out, /bob SIGNED this draft/);
  r.t(["wait", "cy", "--max", "1"]);
  fs.writeFileSync(r.final, "# Final, draft 2\n");
  assert.match(r.t(["post", "cy", "-"], "applied ann r2 #1\nSIGN-OFF\n").out, /Next: round 3: ann has the turn/, "an edit voids bob's sign-off");

  r.speak("ann", "SIGN-OFF");
  assert.match(r.speak("bob", "ok\nSIGN-OFF: deadbeef00\n").out, /names a checksum that is not this draft's/);
  r.speak("cy", "no change\nSIGN-OFF\n");
  r.speak("ann", "SIGN-OFF");
  const done = r.speak("bob", "SIGN-OFF");
  assert.match(done.out, /DONE: agreed by all three/);
  assert.match(r.t(["wait", "ann", "--max", "1"]).out, /^DONE: agreed by all three/);
  assert.match(r.t(["watch", "--max", "1"]).out, /WATCH: the run is closed\./);
  assert.match(fs.readFileSync(path.join(r.dir, "roundtable", "RESULT.md"), "utf8"), /\| cy \(penholder\) \| yes \|/);
  assert.deepEqual(fs.readdirSync(path.join(r.dir, "roundtable", "drafts")).sort(),
    ["final-r1.md", "final-r2.md", "final-r3.md", "latest.md"]);
  assert.equal(r.t(["say", "late"]).code, 2, "a closed run takes no more lines");
});

test("a draft edited by anyone but the penholder is put back", () => {
  const r = setUp(["ann", "cy"]);
  r.reviseAll();
  r.t(["wait", "ann", "--max", "1"]);
  fs.writeFileSync(r.final, "written by ann before the penholder\n");
  assert.match(r.t(["post", "ann", "-"], "positions").out, /changed outside the penholder's turn/);
  assert.equal(fs.existsSync(r.final), false, "no penholder draft existed, so none is left");
  r.t(["wait", "cy", "--max", "1"]);
  fs.writeFileSync(r.final, "# Draft 1\n");
  r.t(["post", "cy", "-"], "draft\nSIGN-OFF\n");
  r.t(["wait", "ann", "--max", "1"]);
  fs.writeFileSync(r.final, "# tampered\n");
  const post = r.t(["post", "ann", "-"], "looks right\nSIGN-OFF\n");
  assert.equal(fs.readFileSync(r.final, "utf8"), "# Draft 1\n");
  assert.match(post.out, /DONE: agreed by both/, "the sign-off counts for the restored draft");
  assert.equal(fs.readdirSync(path.join(r.dir, "roundtable", "drafts")).filter((f) => f.startsWith("stray-ann-")).length, 2);
});

test("at the round cap the others confirm or decline and the record says who signed", () => {
  const r = setUp(["ann", "bob", "cy", "dee"], ["--pen", "bob", "--max-rounds", "2"]);
  r.reviseAll();
  for (const n of ["ann", "cy", "dee"]) r.speak(n, "positions");
  r.t(["wait", "bob", "--max", "1"]);
  fs.writeFileSync(r.final, "# Draft 1\n");
  r.t(["post", "bob", "-"], "draft\nSIGN-OFF\n");
  assert.match(r.t(["wait", "ann", "--max", "1"]).out, /THIS IS THE LAST ROUND IN WHICH THE DRAFT CAN CHANGE/);
  r.t(["post", "ann", "-"], "1. objection");
  r.speak("cy", "SIGN-OFF");
  r.speak("dee", "1. another objection");
  assert.match(r.t(["wait", "bob", "--max", "1"]).out, /THIS IS YOUR LAST EDIT/);
  fs.writeFileSync(r.final, "# Draft 2, with the disagreements printed\n");
  assert.match(r.t(["post", "bob", "-"], "moved to disagreements\nSIGN-OFF\n").out, /Next: confirmation: ann has the turn/);

  assert.match(r.t(["wait", "bob", "--max", "1"]).out, /NOT YET: confirmation: ann has the turn/);
  assert.match(r.t(["wait", "ann", "--max", "1"]).out, /^YOUR TURN: confirmation\.[\s\S]*CONFIRMATION\. The final report can no longer change/);
  r.t(["post", "ann", "-"], "SIGN-OFF");
  r.speak("cy", "NOT SIGNED\nThe estimate for change 2 has no source.");
  const done = r.speak("dee", "SIGN-OFF");
  assert.match(done.out, /DONE: closed at the round cap; signed by: ann, dee, bob; not signed by: cy/);
  const record = fs.readFileSync(path.join(r.dir, "roundtable", "RESULT.md"), "utf8");
  assert.match(record, /## Not signed by cy: its last turn\s+NOT SIGNED\s+The estimate for change 2 has no source\./);
});

test("revised refuses a truncated or unmarked v2", () => {
  const r = setUp(["ann", "cy"]);
  const short = path.join(r.dir, "review-ann-v2.md");
  fs.writeFileSync(short, "## 0. What changed in v2\nrewritten from memory\n");
  assert.match(r.t(["revised", "ann", short]).out, /much shorter than your first report/);
  fs.copyFileSync(path.join(r.dir, "review-ann.md"), short);
  assert.match(r.t(["revised", "ann", short]).out, /no 'What changed in v2' section/);
  assert.match(r.t(["revised", "ann", path.join(r.dir, "review-ann.md")]).out, /with -v2\.md at the end/);
  assert.match(r.t(["revised", "zed", short]).out, /Unknown agent id "zed"\. The ids in this run: ann, cy\./);
  assert.match(r.t(["status"]).out, /Phase: revise[\s\S]*not yet recorded by: ann, cy\./);
});

test("the skill ships no project-specific or machine-specific text", () => {
  for (const f of ["SKILL.md", "prompt-template.md", "roundtable.mjs", "orchestrate.mjs"]) {
    assert.doesNotMatch(fs.readFileSync(path.join(SKILL, f), "utf8"), /prspctv|supabase|\/Users\/|founder/i, f);
  }
});
