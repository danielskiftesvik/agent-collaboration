import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DRIVER = fileURLToPath(new URL("../skills/roundtable/orchestrate.mjs", import.meta.url));
const STUB = fileURLToPath(new URL("./fixtures/roundtable-stub-agent.mjs", import.meta.url));

function makePlan(extra = {}, participants) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "ac-rt-orch-")));
  const brief = path.join(root, "brief.md");
  fs.writeFileSync(brief, "# Brief\nReview the thing.\n");
  const plan = {
    dir: path.join(root, "out"), brief, prefix: "review",
    participants: participants ?? [
      { id: "ann", harness: "stub" }, { id: "bob", harness: "stub" },
      { id: "cheap", harness: "stub", agree: false }, { id: "cy", harness: "stub" }],
    ...extra
  };
  const file = path.join(root, "plan.json");
  fs.writeFileSync(file, JSON.stringify(plan));
  return { file, plan };
}

function drive(sub, file, mode) {
  const r = spawnSync(process.execPath, [DRIVER, sub, file], {
    encoding: "utf8", env: { ...process.env, ROUNDTABLE_STUB: STUB, STUB_MODE: mode ?? "" }
  });
  return { code: r.status, out: r.stdout + r.stderr };
}

test("orchestrate runs first reports, revision and the conversation to an agreed result", () => {
  const { file, plan } = makePlan();
  const r = drive("run", file);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /RESULT: agreed by all three/);
  for (const id of ["ann", "bob", "cheap", "cy"]) assert.ok(fs.existsSync(path.join(plan.dir, `review-${id}.md`)), id);
  assert.ok(!fs.existsSync(path.join(plan.dir, "review-cheap-v2.md")), "a report-only participant does not revise");
  const prompt = fs.readFileSync(path.join(plan.dir, "roundtable", "PROMPT.md"), "utf8");
  assert.match(prompt, /There are 4: yours and 3 others/);
  assert.match(prompt, /Speaking order in step 2: `ann`, `bob`, `cy`/);
  const talk = fs.readFileSync(path.join(plan.dir, "roundtable", "discussion.md"), "utf8");
  assert.match(talk, /Round 1 · cy \(penholder\)[\s\S]*Round 2 · ann[\s\S]*Round 2 · bob/);
  assert.equal(fs.readFileSync(path.join(plan.dir, "review-final.md"), "utf8"), "# Final\n");
  assert.match(drive("run", file).out, /RESULT: agreed by all three/, "a second run finds everything done");
});

test("orchestrate drops a participant that writes no report and goes on", () => {
  const { file, plan } = makePlan();
  const r = drive("run", file, "silent:bob");
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /bob: DROPPED, no report/);
  assert.match(r.out, /RESULT: agreed by both/);
  assert.match(r.out, /Left out: bob/);
  assert.ok(!fs.existsSync(path.join(plan.dir, "review-bob.md")));
});

test("orchestrate reports an agent that never signs as closed at the cap, not as agreement", () => {
  const { file } = makePlan({ maxRounds: 2 });
  const r = drive("run", file, "objects:ann");
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /RESULT: closed at the round cap; signed by: bob, cy; not signed by: ann/);
});

test("check lists the participants and a bad plan is refused before anything starts", () => {
  const { file } = makePlan();
  assert.match(drive("check", file).out, /cy\s+stub, model \(harness default\); agrees, holds the pen/);
  const bad = makePlan({}, [{ id: "a", harness: "nope" }, { id: "b", harness: "stub" }]);
  assert.match(drive("check", bad.file).out, /STOPPED: Plan: participant a: harness "nope" is not one of claude, codex, agy/);
  const one = makePlan({}, [{ id: "a", harness: "stub" }, { id: "b", harness: "stub", agree: false }]);
  assert.match(drive("run", one.file).out, /STOPPED: Plan: two to eight participants take part in the agreement/);
});
