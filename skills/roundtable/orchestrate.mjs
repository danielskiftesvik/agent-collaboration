#!/usr/bin/env node
// Roundtable, orchestrated: one driver runs the whole process with headless sessions.
//
//   node orchestrate.mjs run <plan.json>      first reports -> revise -> agree -> result
//   node orchestrate.mjs check <plan.json>    validate the plan and print what would run
//
// The driver starts one headless session per participant, lets each write its report
// alone, resumes the agreeing sessions for the revision, and then passes the turns of
// the conversation itself: it takes each agent's packet from the turn-keeper and
// resumes that agent's session with it. The turn-keeper (roundtable.mjs, copied into
// the run as turn.mjs) still enforces order, sign-offs, penholder-only edits and the
// round cap. A run that stops can be started again with the same command: finished
// steps are skipped. No dependencies; Node 20 or newer.
import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TOOL = path.join(HERE, "roundtable.mjs");
const ID_RE = /^[a-z][a-z0-9-]{0,15}$/;
const MIN = 60_000;

class Refusal extends Error {}
const refuse = (m) => {
  throw new Refusal(m);
};
const say = (line = "") => process.stdout.write(line + "\n");
const clock = () => new Date().toTimeString().slice(0, 5);

// ---------------------------------------------------------------- harnesses

// Session variables of a parent Claude Code process must not leak into a child one.
const CLAUDE_PARENT_VARS = ["CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "CLAUDE_CODE_SESSION_ID",
  "CLAUDE_CODE_MESSAGING_SOCKET", "CLAUDE_CODE_CHILD_SESSION", "CLAUDE_CODE_SESSION_ATTENDED",
  "CLAUDE_CODE_CHILD_NOTES_DIR", "CLAUDE_CODE_EXECPATH", "CLAUDE_PID", "CLAUDE_EFFORT"];

/**
 * Each harness: how to start a headless session, how to resume it, and where its
 * session id comes from. `fence` says what keeps the session inside the reports folder.
 */
const HARNESSES = {
  claude: {
    label: "Claude Code",
    fence: "auto permission mode, and the prompt",
    newSession: () => crypto.randomUUID(),
    argv(p, c) {
      const a = ["-p", c.resume ? "--resume" : "--session-id", c.session, "--permission-mode", "auto",
        "--strict-mcp-config", "--output-format", "json"];
      if (p.model) a.push("--model", p.model);
      if (p.effort) a.push("--effort", p.effort);
      for (const d of c.readDirs) a.push("--add-dir", d);
      return ["claude", [...a, "--", c.prompt]]; // "--": --add-dir takes several values and would swallow the prompt
    },
    env(env) {
      for (const k of CLAUDE_PARENT_VARS) delete env[k];
    },
    reply: (out) => JSON.parse(out).result ?? ""
  },
  codex: {
    label: "OpenAI Codex CLI",
    fence: "sandbox: writes only inside the reports folder",
    argv(p, c) {
      const a = c.resume ? ["exec", "resume", c.session] : ["exec", "-s", "workspace-write", "-C", c.dir];
      a.push("--skip-git-repo-check", "--json", "-o", c.lastFile);
      if (p.model) a.push("-m", p.model);
      if (p.effort) a.push("-c", `model_reasoning_effort=${p.effort}`);
      return ["codex", [...a, c.prompt]];
    },
    sessionFrom(out) {
      for (const line of out.split("\n")) {
        if (!line.includes("thread.started")) continue;
        try {
          return JSON.parse(line).thread_id ?? null;
        } catch { /* not this line */ }
      }
      return null;
    },
    reply: (out, c) => (fs.existsSync(c.lastFile) ? fs.readFileSync(c.lastFile, "utf8") : "")
  },
  agy: {
    label: "Antigravity CLI",
    fence: "the prompt only (permission prompts are off)",
    argv(p, c) {
      const a = ["--dangerously-skip-permissions", "--output-format", "json",
        "--print-timeout", `${Math.ceil(c.timeoutMs / MIN)}m`];
      if (p.model) a.push("--model", p.model);
      for (const d of [c.dir, ...c.readDirs]) a.push("--add-dir", d);
      if (c.resume) a.push("--conversation", c.session);
      return ["agy", [...a, "-p", c.prompt]];
    },
    sessionFrom(out) {
      try {
        const j = JSON.parse(out);
        return j.conversation_id ?? j.conversationId ?? null;
      } catch {
        return null;
      }
    },
    reply(out) {
      try {
        return JSON.parse(out).response ?? "";
      } catch {
        return out;
      }
    }
  },
  opencode: {
    // OpenCode 2: `opencode run --format json` prints NDJSON events (step_start, text,
    // tool_use, step_finish, error), each carrying the sessionID. The project folder is
    // the cwd (V2 has no --dir), effort is part of the model reference
    // (provider/model#variant), and --auto approves every permission not explicitly
    // denied, reading outside the cwd included. It can exit 0 after an error event.
    label: "OpenCode",
    fence: "auto-approved permissions (--auto), and the prompt",
    check(p) {
      if (p.effort && !p.model) return "OpenCode takes an effort only with a model (it becomes provider/model#effort); give \"model\" or leave \"effort\" out.";
      return null;
    },
    argv(p, c) {
      const a = ["run", "--format", "json", "--auto"];
      if (c.resume) a.push("--session", c.session);
      if (p.model) a.push("--model", p.effort && !p.model.includes("#") ? `${p.model}#${p.effort}` : p.model);
      return [process.env.AGENT_COLLAB_OPENCODE_BIN || "opencode", [...a, c.prompt]];
    },
    sessionFrom(out) {
      for (const ev of ndjson(out)) if (ev.sessionID) return ev.sessionID;
      return null;
    },
    failed(out) {
      const ev = ndjson(out).find((e) => e.type === "error");
      return ev ? `OpenCode reported an error: ${ev.error?.data?.message ?? ev.error?.message ?? JSON.stringify(ev.error)}` : null;
    },
    reply(out) {
      // The answer is the text of the last step that did not end in tool calls.
      let text = "";
      let step = "";
      for (const ev of ndjson(out)) {
        if (ev.type === "step_start") step = "";
        else if (ev.type === "text") step += ev.part?.text ?? "";
        else if (ev.type === "step_finish" && ev.part?.reason !== "tool-calls") text = step;
      }
      return text || step;
    }
  }
};

function ndjson(out) {
  const events = [];
  for (const line of (out ?? "").split("\n")) {
    if (!line.trim()) continue;
    try {
      events.push(JSON.parse(line));
    } catch { /* not an event line */ }
  }
  return events;
}

function stubHarness() {
  // Test seam: ROUNDTABLE_STUB names a script run as `node <stub> <id> <new|resume> <prompt file> <dir>`.
  const stub = process.env.ROUNDTABLE_STUB;
  return {
    label: "stub",
    fence: "none (test stub)",
    newSession: () => "stub-session",
    argv(p, c) {
      const f = path.join(c.logs, `${p.id}-prompt-${Date.now()}-${crypto.randomUUID().slice(0, 6)}.txt`);
      fs.writeFileSync(f, c.prompt);
      return [process.execPath, [stub, p.id, c.resume ? "resume" : "new", f, c.dir]];
    },
    reply: (out) => out
  };
}

const harnessOf = (p) => (p.harness === "stub" && process.env.ROUNDTABLE_STUB ? stubHarness() : HARNESSES[p.harness]);

/** Run one headless call. Resolves {ok, why, reply, session}; never rejects. */
function call(plan, p, st, prompt, timeoutMs, tag) {
  const h = harnessOf(p);
  const mine = st.sessions[p.id] ?? {};
  const resume = Boolean(mine.session);
  const session = mine.session ?? h.newSession?.() ?? null;
  const logs = path.join(plan.driverDir, "logs");
  const lastFile = path.join(logs, `${p.id}-${tag}-last.txt`);
  fs.rmSync(lastFile, { force: true });
  const ctx = { dir: plan.dir, readDirs: plan.readDirs, prompt, resume, session, timeoutMs, lastFile, logs };
  const [bin, args] = h.argv(p, ctx);
  const env = { ...process.env, ...(p.env ?? {}) };
  h.env?.(env);
  const logFile = path.join(logs, `${p.id}-${tag}.log`);
  return new Promise((resolve) => {
    let out = "";
    let err = "";
    let timedOut = false;
    const child = spawn(bin, args, { cwd: plan.dir, env, stdio: ["ignore", "pipe", "pipe"] });
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
      setTimeout(() => child.kill("SIGKILL"), 5000).unref();
    }, timeoutMs);
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    const done = (code, spawnError) => {
      clearTimeout(timer);
      fs.writeFileSync(logFile, `$ ${bin} ${args.slice(0, -1).join(" ")} <prompt>\n--- prompt\n${prompt}\n--- stdout\n${out}\n--- stderr\n${err}\n--- exit ${code}\n`);
      const found = resume ? session : (h.sessionFrom ? h.sessionFrom(out) : session);
      if (found && !resume && code === 0 && !timedOut) { // a failed start leaves nothing to resume
        st.sessions[p.id] = { session: found };
        saveDriver(plan, st);
      }
      let why = null;
      if (spawnError) why = `could not start ${bin}: ${spawnError.message}`;
      else if (timedOut) why = `timed out after ${Math.round(timeoutMs / MIN)} min`;
      else if (code !== 0) why = `${bin} exited with code ${code}`;
      else if (!found) why = `${bin} gave no session id to resume`;
      else if (h.failed) why = h.failed(out);
      let reply = "";
      try {
        reply = h.reply(out, ctx);
      } catch { /* an unparsable reply is not a failure of the step itself */ }
      resolve({ ok: !why, why, reply, log: logFile });
    };
    child.on("error", (e) => done(null, e));
    child.on("close", (code) => done(code, null));
  });
}

// ---------------------------------------------------------------- plan and state

function loadPlan(file) {
  if (!file) refuse("Give the path to the plan file.");
  file = path.resolve(file);
  if (!fs.existsSync(file)) refuse(`No plan at ${file}.`);
  let plan;
  try {
    plan = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) {
    refuse(`The plan is not valid JSON: ${e.message}`);
  }
  const need = (cond, msg) => cond || refuse(`Plan: ${msg}`);
  need(typeof plan.dir === "string" && path.isAbsolute(plan.dir), '"dir" is the full path of the folder the reports go in.');
  need(typeof plan.brief === "string" && path.isAbsolute(plan.brief) && fs.existsSync(plan.brief), '"brief" is the full path of an existing brief file.');
  need(typeof plan.prefix === "string" && /^[a-z0-9][a-z0-9-]*$/.test(plan.prefix), '"prefix" names the report files (lower-case letters, digits, hyphens), as in <prefix>-<id>.md.');
  need(Array.isArray(plan.participants) && plan.participants.length >= 2, '"participants" lists at least two.');
  const ids = new Set();
  for (const p of plan.participants) {
    need(ID_RE.test(p.id ?? "") && !ids.has(p.id), `participant id ${JSON.stringify(p.id)} must be unique: lower-case letters, digits or hyphens, at most 16 characters.`);
    ids.add(p.id);
    need(harnessOf(p), `participant ${p.id}: harness ${JSON.stringify(p.harness)} is not one of ${Object.keys(HARNESSES).join(", ")}.`);
    const wrong = harnessOf(p).check?.(p);
    need(!wrong, `participant ${p.id}: ${wrong}`);
    need(p.env === undefined || (p.env && typeof p.env === "object"), `participant ${p.id}: "env" is an object of environment variables.`);
  }
  plan.agreeing = plan.participants.filter((p) => p.agree !== false);
  need(plan.agreeing.length >= 2 && plan.agreeing.length <= 8, "two to eight participants take part in the agreement (\"agree\": false leaves one out).");
  plan.pen ??= plan.agreeing.at(-1).id;
  need(plan.agreeing.some((p) => p.id === plan.pen), `"pen" ${JSON.stringify(plan.pen)} is not an agreeing participant.`);
  for (const k of ["rules", "structure"]) {
    need(plan[k] === undefined || (path.isAbsolute(plan[k]) && fs.existsSync(plan[k])), `"${k}" is the full path of an existing file.`);
  }
  plan.readDirs = plan.readDirs ?? [];
  need(Array.isArray(plan.readDirs) && plan.readDirs.every((d) => path.isAbsolute(d) && fs.existsSync(d)), '"readDirs" lists full paths of existing folders the sessions may read.');
  plan.final ??= `${plan.prefix}-final.md`;
  plan.maxRounds ??= 4;
  plan.owner ??= "the user";
  const t = plan.timeoutMinutes ?? {};
  plan.timeouts = { report: (t.report ?? 90) * MIN, revise: (t.revise ?? 75) * MIN, turn: (t.turn ?? 30) * MIN };
  plan.runDir = path.join(plan.dir, "roundtable");
  plan.driverDir = path.join(plan.dir, "driver");
  plan.turn = path.join(plan.runDir, "turn.mjs");
  plan.reportOf = (p) => path.join(plan.dir, `${plan.prefix}-${p.id}.md`);
  return plan;
}

const driverFile = (plan) => path.join(plan.driverDir, "state.json");
function loadDriver(plan) {
  return fs.existsSync(driverFile(plan)) ? JSON.parse(fs.readFileSync(driverFile(plan), "utf8"))
    : { sessions: {}, dropped: {}, started: new Date().toISOString() };
}
function saveDriver(plan, st) {
  fs.writeFileSync(driverFile(plan) + ".tmp", JSON.stringify(st, null, 1));
  fs.renameSync(driverFile(plan) + ".tmp", driverFile(plan));
}

function turnState(plan) {
  // The turn-keeper writes its state at the first command that changes it.
  const f = path.join(plan.runDir, "state.json");
  return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")) : { phase: "revise", round: 0, turn: null, agents: {} };
}
function keeper(plan, args) {
  const r = spawnSync(process.execPath, [plan.turn, ...args], { encoding: "utf8" });
  return { code: r.status, out: (r.stdout ?? "") + (r.stderr ?? "") };
}

// ---------------------------------------------------------------- prompts

const HEADLESS = "You run headless: nobody can answer a question, so decide and go on.";

const reportPrompt = (plan, p) =>
  `Read the brief at ${plan.brief} and carry it out in full. Write your report to exactly this file: `
  + `${plan.reportOf(p)}. Work alone: do not read any other report in ${plan.dir}. Write nothing outside `
  + `${plan.dir}. ${HEADLESS} When the file is written, reply with its path and stop.`;

const revisePrompt = (plan, p) =>
  `Read ${path.join(plan.runDir, "PROMPT.md")} and do its Step 1 only, as agent "${p.id}". Your first-round `
  + `report is ${plan.reportOf(p)}. A driver passes the turns in this run, so its instructions about waiting do `
  + `not apply to you: after you have run the "revised" command, reply with one line and stop. Do not run the `
  + `"wait" command, now or later. ${HEADLESS}`;

const turnPrompt = (plan, p, packet, again) =>
  (again ? "Your turn was not posted: the turn-keeper still shows it as yours. Do it now.\n\n" : "")
  + `It is your turn in the roundtable. You are "${p.id}"; the rules are in ${path.join(plan.runDir, "PROMPT.md")}. `
  + "Do exactly what the packet below says: write your turn text to the file it names and run the \"post\" "
  + "command it gives. Then reply with one line and stop. Do not run \"wait\": the driver resumes you for your "
  + `next turn. ${HEADLESS}\n\n${packet}`;

// ---------------------------------------------------------------- phases

async function phaseReports(plan, st) {
  const todo = plan.participants.filter((p) => !fs.existsSync(plan.reportOf(p)) && !st.dropped[p.id]);
  if (todo.length) say(`[${clock()}] First reports: starting ${todo.map((p) => p.id).join(", ")} (each alone, in parallel).`);
  await Promise.all(todo.map(async (p) => {
    const r = await call(plan, p, st, reportPrompt(plan, p), plan.timeouts.report, "report");
    const wrote = fs.existsSync(plan.reportOf(p)) && fs.statSync(plan.reportOf(p)).size > 0;
    if (!wrote) {
      st.dropped[p.id] = `no report: ${r.why ?? "the session ended without writing the file"} (log: ${r.log})`;
      saveDriver(plan, st);
    }
    say(`[${clock()}]   ${p.id}: ${wrote ? "report written" : `DROPPED, ${st.dropped[p.id]}`}`);
  }));
  const agreeing = plan.agreeing.filter((p) => !st.dropped[p.id]);
  if (agreeing.length < 2) refuse(`Fewer than two agreeing participants produced a report (${agreeing.map((p) => p.id).join(", ") || "none"}). Nothing to agree on.`);
  if (st.dropped[plan.pen]) refuse(`The penholder ${plan.pen} produced no report. Name another "pen" in the plan and run again.`);
  return agreeing;
}

function phaseInit(plan, agreeing) {
  if (fs.existsSync(path.join(plan.runDir, "config.json"))) return;
  const reports = fs.readdirSync(plan.dir).filter((f) => f.startsWith(`${plan.prefix}-`) && f.endsWith(".md")
    && !f.endsWith("-v2.md") && f !== plan.final);
  const args = ["init", "--dir", plan.dir, "--glob", `${plan.prefix}-*.md`, "--brief", plan.brief,
    "--final", plan.final, "--max-rounds", String(plan.maxRounds), "--owner", plan.owner,
    "--expect", String(reports.length), "--pen", plan.pen];
  if (plan.rules) args.push("--rules", plan.rules);
  if (plan.structure) args.push("--structure", plan.structure);
  for (const p of agreeing) args.push("--agent", `${p.id}|${harnessOf(p).label}|${path.basename(plan.reportOf(p))}`);
  const r = spawnSync(process.execPath, [TOOL, ...args], { encoding: "utf8" });
  if (r.status !== 0) refuse(`Setting up the conversation failed:\n${r.stdout}${r.stderr}`);
  say(`[${clock()}] Conversation set up in ${plan.runDir} (${reports.length} first-round reports, ${agreeing.length} agreeing).`);
}

async function phaseRevise(plan, st, agreeing) {
  const ts = turnState(plan);
  if (ts.phase !== "revise") return;
  const todo = agreeing.filter((p) => !ts.agents[p.id]?.v2);
  say(`[${clock()}] Revision: resuming ${todo.map((p) => p.id).join(", ")} (in parallel).`);
  const failed = [];
  await Promise.all(todo.map(async (p) => {
    let r = await call(plan, p, st, revisePrompt(plan, p), plan.timeouts.revise, "revise");
    let ok = Boolean(turnState(plan).agents[p.id]?.v2);
    if (!ok && r.ok) {
      r = await call(plan, p, st, `Your revised report is not recorded yet. ${revisePrompt(plan, p)}`, plan.timeouts.revise, "revise-2");
      ok = Boolean(turnState(plan).agents[p.id]?.v2);
    }
    say(`[${clock()}]   ${p.id}: ${ok ? "revised report recorded" : `NOT recorded (${r.why ?? "it stopped without running revised"}; log: ${r.log})`}`);
    if (!ok) failed.push(p.id);
  }));
  if (failed.length) refuse(`No revised report from: ${failed.join(", ")}. Fix the cause (see the logs) and run again; finished steps are kept.`);
}

async function phaseAgree(plan, st) {
  const byId = Object.fromEntries(plan.participants.map((p) => [p.id, p]));
  for (;;) {
    const ts = turnState(plan);
    if (ts.phase === "done") return ts;
    const who = ts.turn;
    const where = ts.phase === "confirm" ? "confirmation" : `round ${ts.round}`;
    const packet = keeper(plan, ["wait", who, "--max", "1"]).out;
    if (!packet.startsWith("YOUR TURN")) refuse(`The turn-keeper gave ${who} no packet:\n${packet}`);
    say(`[${clock()}] ${where}: ${who} has the turn.`);
    const moved = () => {
      const now = turnState(plan);
      return now.phase !== ts.phase || now.round !== ts.round || now.turn !== ts.turn;
    };
    let r = await call(plan, byId[who], st, turnPrompt(plan, byId[who], packet, false), plan.timeouts.turn, `${where.replace(" ", "")}`);
    if (!moved() && r.ok) {
      r = await call(plan, byId[who], st, turnPrompt(plan, byId[who], packet, true), plan.timeouts.turn, `${where.replace(" ", "")}-again`);
    }
    if (!moved()) {
      refuse(`${who} did not post its turn in ${where} (${r.why ?? "it stopped without posting"}; log: ${r.log}). `
        + "The conversation is kept as it stands: fix the cause and run again.");
    }
  }
}

async function run(planFile) {
  const plan = loadPlan(planFile);
  fs.mkdirSync(plan.dir, { recursive: true });
  fs.mkdirSync(path.join(plan.driverDir, "logs"), { recursive: true });
  const st = loadDriver(plan);
  st.dropped = {}; // a participant that failed last time gets another try
  saveDriver(plan, st);
  const agreeing = await phaseReports(plan, st);
  phaseInit(plan, agreeing);
  await phaseRevise(plan, st, agreeing);
  const end = await phaseAgree(plan, st);
  say();
  say(`RESULT: ${end.result}`);
  say(`Final report: ${path.join(plan.dir, plan.final)}`);
  say(`Record: ${path.join(plan.runDir, "RESULT.md")}`);
  say(`Conversation: ${path.join(plan.runDir, "discussion.md")}`);
  const dropped = Object.entries(st.dropped);
  if (dropped.length) say(`Left out: ${dropped.map(([id, why]) => `${id} (${why})`).join("; ")}`);
}

function check(planFile) {
  const plan = loadPlan(planFile);
  say(`Reports folder: ${plan.dir}`);
  say(`Brief: ${plan.brief}`);
  say(`Final report: ${path.join(plan.dir, plan.final)}; the draft may change for at most ${plan.maxRounds} rounds.`);
  say("Participants:");
  for (const p of plan.participants) {
    const h = harnessOf(p);
    const found = p.harness === "stub" || spawnSync("which", [h.argv(p, { dir: "", readDirs: [], prompt: "", timeoutMs: MIN, session: "x", lastFile: "", logs: "" })[0]]).status === 0;
    say(`  ${p.id.padEnd(16)} ${h.label}, model ${p.model ?? "(harness default)"}${p.effort ? `, effort ${p.effort}` : ""}; `
      + `${p.agree === false ? "report only" : p.id === plan.pen ? "agrees, holds the pen" : "agrees"}; `
      + `kept in bounds by: ${h.fence}${found ? "" : "; NOT FOUND on PATH"}`);
  }
  say(`Time limits: report ${plan.timeouts.report / MIN} min, revision ${plan.timeouts.revise / MIN} min, turn ${plan.timeouts.turn / MIN} min.`);
}

const [sub, file] = process.argv.slice(2);
try {
  if (sub === "run") await run(file);
  else if (sub === "check") check(file);
  else say("usage: node orchestrate.mjs <run | check> <plan.json>");
} catch (e) {
  if (!(e instanceof Refusal)) throw e;
  say(`STOPPED: ${e.message}`);
  process.exitCode = 2;
}
