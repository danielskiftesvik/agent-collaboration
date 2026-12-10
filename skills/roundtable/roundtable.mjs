#!/usr/bin/env node
// Roundtable: agent sessions on different harnesses revise their reports and agree
// on one final report, in one shared conversation, with no human passing turns.
//
// Set up a run (from the skill folder):
//   node roundtable.mjs init --dir <reports folder> --glob '<pattern>' \
//        --agent "<id>|<harness>|<report file>" --agent ... [options]
//
// Inside a run folder the copy is named turn.mjs and the sessions call it themselves:
//   node turn.mjs revised <id> <path to your -v2.md>   record that your revised report is written
//   node turn.mjs wait <id> [--max SECONDS]            block until it is your turn (or NOT YET / DONE)
//   node turn.mjs post <id> <file | ->                 post your turn text and pass the turn
//   node turn.mjs say "<text>"                         the owner: add a line every agent will read
//   node turn.mjs status                               where the run stands
//   node turn.mjs watch [--max SECONDS] [--stall MIN]  the driver: block until the run closes or stalls
//
// The script keeps the speaking order, hands each agent the new part of the
// conversation, binds a sign-off to the draft's checksum, undoes a draft edit made
// by anyone but the penholder, and closes the run. No dependencies; Node 20 or newer.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const ME = fileURLToPath(import.meta.url);
const BASE = path.dirname(ME);
const at = (name) => path.join(BASE, name);
const P = {
  config: at("config.json"), state: at("state.json"), lock: at(".lock"), talk: at("discussion.md"),
  turns: at("turns"), drafts: at("drafts"), result: at("RESULT.md"), prompt: at("PROMPT.md"),
  template: at("prompt-template.md")
};

const SIGN_RE = /^[ \t>*_`-]*SIGN-OFF[*_`]*[ \t]*:?[ \t]*`?([0-9a-fA-F]{6,64})?`?[ \t.]*$/m;
const ID_RE = /^[a-z][a-z0-9-]{0,15}$/;
const WORDS = { 2: "two", 3: "three", 4: "four", 5: "five", 6: "six", 7: "seven", 8: "eight" };
const word = (n) => WORDS[n] ?? String(n);

const DEFAULT_STRUCTURE = `1. **Header.** The authors (model and harness), the date, and what the report rests on.
2. **Summary (one page).** The answer to the brief's main question and the top changes, ranked, each with its expected effect.
3. **What we agree is true.** The findings all of you stand behind, each with its source.
4. **Recommendations, ranked.** For each: the exact change, the expected effect and how it was estimated, the risk, the cost, how to undo it, how to measure it, and who may decide it.
5. **Disagreements that remain.** For each: the question, each side's position in its own words, and what evidence would settle it.
6. **What none of us could verify.**
7. **Corrections to the first-round reports.** Errors found while cross-checking: which report, what it says, the right value and its source.
8. **Where each recommendation came from.** Which first-round reports proposed it.`;

/** A refusal is printed and ends the command without changing the run's state. */
class Refusal extends Error {
  constructor(message, code = 2) {
    super(message);
    this.code = code;
  }
}
const refuse = (message, code = 2) => {
  throw new Refusal(message, code);
};
const say = (line = "") => process.stdout.write(line + "\n");

let C = null; // the run's config

function needRun() {
  if (!fs.existsSync(P.config)) {
    refuse(`There is no run here (no config.json beside this script). Set one up with:\n  node ${q(ME)} init --help`);
  }
  C = JSON.parse(fs.readFileSync(P.config, "utf8"));
  C.finalPath = path.join(C.dir, C.final);
}

function q(p) {
  return /^[\w@%+=:,./-]+$/.test(p) ? p : `'${p.replaceAll("'", "'\\''")}'`;
}

function hhmm() {
  const opts = { hour: "2-digit", minute: "2-digit", hour12: false };
  try {
    return new Intl.DateTimeFormat("en-GB", C?.tz ? { ...opts, timeZone: C.tz } : opts).format(new Date());
  } catch {
    return new Intl.DateTimeFormat("en-GB", opts).format(new Date());
  }
}

function sha(file) {
  if (!fs.existsSync(file) || !fs.statSync(file).isFile() || fs.statSync(file).size === 0) return null;
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}
const short = (h) => (h ? h.slice(0, 12) : "no draft yet");

function sleepMs(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function fresh() {
  const agents = {};
  for (const a of C.order) agents[a] = { v2: null, offset: 0, given: null, signed: null, lastText: "" };
  // phase: revise -> discuss -> confirm -> done
  return { phase: "revise", round: 0, turn: null, turnSince: null, agents, result: null, finalSha: null };
}

function loadState() {
  return fs.existsSync(P.state) ? JSON.parse(fs.readFileSync(P.state, "utf8")) : fresh();
}

function saveState(st) {
  fs.writeFileSync(P.state + ".tmp", JSON.stringify(st, null, 1));
  fs.renameSync(P.state + ".tmp", P.state);
}

/** One read-modify-write of the state under an exclusive lock (an atomic mkdir). */
function locked(fn) {
  fs.mkdirSync(P.turns, { recursive: true });
  fs.mkdirSync(P.drafts, { recursive: true });
  const deadline = Date.now() + 30_000;
  for (;;) {
    try {
      fs.mkdirSync(P.lock);
      break;
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
      try {
        if (Date.now() - fs.statSync(P.lock).mtimeMs > 60_000) {
          fs.rmdirSync(P.lock); // left behind by a killed process
          continue;
        }
      } catch { /* the holder released it between the two calls */ }
      if (Date.now() > deadline) refuse("The turn-keeper is busy. Run the same command again.");
      sleepMs(50);
    }
  }
  try {
    const st = loadState();
    const out = fn(st);
    saveState(st);
    return out;
  } finally {
    try {
      fs.rmdirSync(P.lock);
    } catch { /* already gone */ }
  }
}

function talkAppend(text) {
  if (!fs.existsSync(P.talk)) {
    fs.writeFileSync(P.talk, `# The conversation\n\nOrder: ${C.order.join(", ")}. Penholder: ${C.pen}. `
      + "Written only by the turn-keeper (`turn.mjs`).\n");
  }
  fs.appendFileSync(P.talk, "\n" + text.trimEnd() + "\n");
}
const talkSize = () => (fs.existsSync(P.talk) ? fs.statSync(P.talk).size : 0);
const talkSince = (offset) =>
  fs.existsSync(P.talk) ? fs.readFileSync(P.talk).subarray(offset).toString("utf8").trim() : "";

const cmd = (sub, ...rest) => ["node", q(ME), sub, ...rest].join(" ");
const turnFile = (st, agent) =>
  path.join(P.turns, st.phase === "confirm" ? `confirm-${agent}.md` : `r${st.round}-${agent}.md`);
const everyone = () => (C.order.length === 2 ? "both" : `all ${word(C.order.length)}`);
const signedNow = (st, agent, cur) => Boolean(cur) && st.agents[agent].signed === cur;

// ---------------------------------------------------------------- guidance

function guidance(st, agent) {
  const pen = agent === C.pen;
  const last = st.round >= C.maxRounds;
  const positions = "(1) the changes you now back, ranked, each with its expected effect and its evidence in one "
    + "line; (2) your answer to the brief's main question in at most three lines; (3) every point where another "
    + "revised report, or a turn above, is wrong or weaker than yours: quote it and give your evidence (file:line, "
    + "record id, data file, or a command you ran now with its output); (4) what you concede to the others.";
  if (st.phase === "confirm") {
    return "CONFIRMATION. The final report can no longer change. Read it once more in full. Post one line that "
      + "says only SIGN-OFF, or post NOT SIGNED followed by your reason in at most five lines (it is recorded "
      + "beside the report).";
  }
  if (st.round === 1 && !pen) {
    return `ROUND 1, POSITIONS. Post four numbered parts: ${positions} Do not write or edit the final report.`;
  }
  if (st.round === 1) {
    return `ROUND 1, POSITIONS, THEN THE FIRST DRAFT. Post the same four numbered parts as the others: ${positions} `
      + `Then write the first draft of the final report at\n  ${C.finalPath}\nwith the structure in PROMPT.md, `
      + "section 'The final report'. Where the positions differ and the evidence does not settle it now, put the "
      + "point under 'Disagreements that remain' in each side's words instead of choosing your own view. End your "
      + "turn text with a line that says only SIGN-OFF if you stand behind the draft as written.";
  }
  if (!pen) {
    return "REVIEW THE DRAFT. Read the draft in full. Either end your turn with a line that says only SIGN-OFF, or "
      + "post numbered objections. Each objection names the section and sentence, what is wrong (a fact, a number, "
      + "a ranking, a missing item, your position misstated), your evidence, and the exact replacement text. Answer "
      + "anything addressed to you above. An objection of yours that the penholder has already answered once: "
      + "accept the answer, or give the exact words you want printed under 'Disagreements that remain' (at most "
      + "five lines); do not argue it a third time. Do not edit the draft yourself."
      + (last ? " THIS IS THE LAST ROUND IN WHICH THE DRAFT CAN CHANGE: raise only factual errors and "
        + "misstatements of your own position; for anything else still open, give your dissent text." : "");
  }
  return "REVISE THE DRAFT. For every objection posted since your last turn: apply it, or answer it with evidence. "
    + "An objection repeated after you answered it once goes under 'Disagreements that remain' in the objector's "
    + "own words. Edit the draft, list in your turn what you changed (section, one line each) and what you did not "
    + "change and why, and end with a line that says only SIGN-OFF if you stand behind the result. If nothing "
    + "needs to change, change nothing and post SIGN-OFF."
    + (last ? " THIS IS YOUR LAST EDIT: move every still-open objection into 'Disagreements that remain' in the "
      + "objector's words, fix factual errors, and post SIGN-OFF. After your post the others confirm and the run "
      + "closes." : "");
}

function packet(st, agent) {
  const a = st.agents[agent];
  const cur = sha(C.finalPath);
  a.given = cur;
  const tf = turnFile(st, agent);
  const head = st.phase === "confirm" ? "confirmation" : `round ${st.round} of at most ${C.maxRounds}`;
  const out = [`YOUR TURN: ${head}. You are ${agent}${agent === C.pen ? " (penholder)" : ""}.`];
  out.push(cur ? `Draft: ${C.finalPath}  (sha256 ${cur})`
    : "Draft: not written yet (the penholder writes it at the end of round 1).");
  if (st.phase === "discuss" && st.round === 1) {
    out.push("Before you write, read the other revised reports in full:");
    for (const x of C.order) if (x !== agent) out.push("  " + st.agents[x].v2);
  }
  const news = talkSince(a.offset);
  out.push("", guidance(st, agent), "",
    "Write your turn text to this file:", "  " + tf,
    "then run:", "  " + cmd("post", agent, q(tf)),
    "then run:", "  " + cmd("wait", agent),
    `Keep the turn under about 600 words unless evidence needs more. Rules: ${P.prompt}`, "",
    "----- new in the conversation since your last turn -----",
    news || "(nothing yet: you speak first)",
    "----- end -----");
  return out.join("\n");
}

function heldMinutes(st) {
  return st.turnSince ? Math.floor((Date.now() - st.turnSince) / 60_000) : 0;
}

function waitingLine(st) {
  if (st.phase === "revise") {
    const missing = C.order.filter((x) => !st.agents[x].v2);
    return `step 1 is still running; revised report not yet recorded by: ${missing.join(", ")}.`;
  }
  const where = st.phase === "confirm" ? "confirmation" : `round ${st.round}`;
  return `${where}: ${st.turn} has the turn (${heldMinutes(st)} min so far).`;
}

function doneBlock(st) {
  return [
    `DONE: ${st.result}`,
    `Final report: ${C.finalPath}  (sha256 ${st.finalSha})`,
    `Record: ${P.result}`,
    `Conversation: ${P.talk}`,
    "",
    `Now reply to ${C.owner} with the final report's path, the result line above and, in at most five lines, `
      + "anything you still disagree with. Then stop."
  ].join("\n");
}

// ---------------------------------------------------------------- run commands

function cmdRevised(agent, file) {
  file = path.resolve(file);
  const name = path.basename(file);
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) refuse(`No file at ${file}. Nothing was recorded.`);
  if (!name.endsWith("-v2.md")) {
    refuse("The revised report must have your first report's name with -v2.md at the end. Nothing was recorded.");
  }
  if (fs.realpathSync(path.dirname(file)) !== fs.realpathSync(C.dir)) {
    refuse(`The revised report belongs in ${C.dir}. Nothing was recorded.`);
  }
  const v1 = file.slice(0, -"-v2.md".length) + ".md";
  const size = fs.statSync(file).size;
  if (fs.existsSync(v1) && size < 0.6 * fs.statSync(v1).size) {
    refuse(`Your v2 (${size} bytes) is much shorter than your first report (${fs.statSync(v1).size} bytes). `
      + "A revision keeps the whole report: copy the first report and edit the copy. Nothing was recorded.");
  }
  if (!fs.readFileSync(file, "utf8").toLowerCase().includes("what changed in v2")) {
    refuse("Your v2 has no 'What changed in v2' section (PROMPT.md, step 1). Nothing was recorded.");
  }
  locked((st) => {
    if (st.phase !== "revise") refuse(`Step 1 is closed; the conversation has started. Run: ${cmd("wait", agent)}`, 0);
    st.agents[agent].v2 = file;
    const missing = C.order.filter((x) => !st.agents[x].v2);
    if (missing.length === 0) {
      Object.assign(st, { phase: "discuss", round: 1, turn: C.order[0], turnSince: Date.now() });
      talkAppend(`Step 2 opened ${hhmm()}. Revised reports:\n`
        + C.order.map((x) => `- ${x}: \`${st.agents[x].v2}\``).join("\n"));
    }
    say(`Recorded ${name} for ${agent}.`);
    say(missing.length ? `Still waiting for: ${missing.join(", ")}.`
      : `Everyone is in: the conversation is open, ${C.order[0]} speaks first.`);
    say(`Now run: ${cmd("wait", agent)}`);
  });
}

function cmdWait(agent, maxSeconds) {
  const deadline = Date.now() + Math.max(1, maxSeconds) * 1000;
  for (;;) {
    const line = locked((st) => {
      if (st.phase === "done") {
        say(doneBlock(st));
        return null;
      }
      if (st.phase === "revise" && !st.agents[agent].v2) {
        say("NOT STARTED: you have not recorded your revised report. Finish step 1 in PROMPT.md, then run: "
          + cmd("revised", agent, "<full path to your -v2.md>"));
        return null;
      }
      if (st.phase !== "revise" && st.turn === agent) {
        say(packet(st, agent));
        return null;
      }
      return waitingLine(st);
    });
    if (line === null) return;
    if (Date.now() >= deadline) {
      say(`NOT YET: ${line}`);
      say("Run the same command again now, and keep doing so until it prints YOUR TURN or DONE. Do not stop, and "
        + `do not ask ${C.owner} anything.`);
      return;
    }
    sleepMs(Math.min(3000, Math.max(50, deadline - Date.now())));
  }
}

function finish(st, result) {
  const cur = sha(C.finalPath);
  Object.assign(st, { phase: "done", result, finalSha: cur, turn: null });
  const lines = ["# Result", "", `- Result: **${result}**`, `- Closed: ${hhmm()}`,
    `- Final report: \`${C.finalPath}\``, `- sha256: \`${cur}\``,
    `- Rounds used: ${st.round} of at most ${C.maxRounds}`, "", "| Agent | Signed this text |", "|---|---|"];
  for (const x of C.order) {
    lines.push(`| ${x}${x === C.pen ? " (penholder)" : ""} | ${signedNow(st, x, cur) ? "yes" : "no"} |`);
  }
  for (const x of C.order) {
    if (!signedNow(st, x, cur)) lines.push("", `## Not signed by ${x}: its last turn`, "", st.agents[x].lastText || "(none)");
  }
  lines.push("", `Conversation: \`${P.talk}\`. Drafts by round: \`${P.drafts}\`.`);
  fs.writeFileSync(P.result, lines.join("\n") + "\n");
  talkAppend(`## Closed ${hhmm()}\n\n${result}. Final text sha256 \`${cur}\`. Record: \`${P.result}\`.`);
}

function advance(st) {
  const cur = sha(C.finalPath);
  if (cur && C.order.every((x) => st.agents[x].signed === cur)) return finish(st, `agreed by ${everyone()}`);
  const others = C.order.filter((x) => x !== C.pen);
  const closeAtCap = () => {
    const yes = C.order.filter((x) => signedNow(st, x, cur));
    const no = C.order.filter((x) => !yes.includes(x));
    finish(st, `closed at the round cap; signed by: ${yes.join(", ") || "nobody"}; not signed by: ${no.join(", ")}`);
  };
  if (st.phase === "discuss") {
    const i = C.order.indexOf(st.turn);
    if (i + 1 < C.order.length) {
      st.turn = C.order[i + 1];
    } else if (st.round >= C.maxRounds) {
      const pending = others.filter((x) => st.agents[x].signed !== cur);
      if (pending.length === 0) return closeAtCap();
      Object.assign(st, { phase: "confirm", turn: pending[0] });
    } else {
      st.round += 1;
      st.turn = C.order[0];
    }
  } else {
    const later = others.slice(others.indexOf(st.turn) + 1).filter((x) => st.agents[x].signed !== cur);
    if (later.length === 0) return closeAtCap();
    st.turn = later[0];
  }
  st.turnSince = Date.now();
}

function cmdPost(agent, src) {
  let text;
  if (src === "-") {
    text = fs.readFileSync(0, "utf8");
  } else {
    src = path.resolve(src);
    if (!fs.existsSync(src) || !fs.statSync(src).isFile()) refuse(`No file at ${src}. Nothing was posted.`);
    text = fs.readFileSync(src, "utf8");
  }
  text = text.trim();
  if (!text) refuse("Your turn text is empty. Nothing was posted.");
  const final = C.finalPath;
  locked((st) => {
    if (st.phase === "done") return say(doneBlock(st));
    if (st.phase === "revise") {
      refuse(`The conversation has not started (step 1 is still running). Nothing was posted. Run: ${cmd("wait", agent)}`);
    }
    if (st.turn !== agent) {
      refuse(`It is not your turn (${st.turn} has it). Nothing was posted. Run: ${cmd("wait", agent)}`);
    }
    const a = st.agents[agent];
    const pen = agent === C.pen;
    const notes = [];
    const latest = path.join(P.drafts, "latest.md");
    let cur = sha(final);
    if (pen && st.phase === "discuss") {
      if (!cur) {
        refuse(`You are the penholder and there is no draft at ${final}. Write it, then post again. Nothing was posted.`);
      }
      fs.copyFileSync(final, path.join(P.drafts, `final-r${st.round}.md`));
      fs.copyFileSync(final, latest);
    } else if (cur !== a.given) {
      // Only the penholder edits the draft, and only in its own turn: put the last draft back.
      const stray = path.join(P.drafts, `stray-${agent}-${Date.now()}.md`);
      if (cur) fs.copyFileSync(final, stray);
      if (fs.existsSync(latest)) fs.copyFileSync(latest, final);
      else if (fs.existsSync(final)) fs.rmSync(final);
      notes.push("the draft was changed outside the penholder's turn; it was set back to the penholder's last "
        + `version (none, if the penholder had not written one) and the changed copy kept at \`${stray}\``);
      cur = sha(final);
    }
    const m = SIGN_RE.exec(text);
    let signed = false;
    if (m && !cur) notes.push("SIGN-OFF does not count: there is no draft yet");
    else if (m && m[1] && !cur.startsWith(m[1].toLowerCase())) {
      notes.push("SIGN-OFF does not count: it names a checksum that is not this draft's");
    } else if (m) signed = true;
    a.signed = signed ? cur : null;
    a.lastText = text.slice(0, 4000);
    const label = st.phase === "confirm" ? "Confirmation" : `Round ${st.round}`;
    let foot = `turn-keeper: draft \`${short(cur)}\`; ${agent} ${signed ? "SIGNED this draft" : "did not sign"}.`;
    if (notes.length) foot += ` Note: ${notes.join("; ")}.`;
    talkAppend(`## ${label} · ${agent}${pen ? " (penholder)" : ""} · ${hhmm()}\n\n${text}\n\n> ${foot}`);
    a.offset = talkSize();
    advance(st);
    say(`Posted. ${foot}`);
    say(st.phase === "done" ? doneBlock(st) : `Next: ${waitingLine(st)} Now run: ${cmd("wait", agent)}`);
  });
}

function cmdSay(text) {
  text = (text ?? "").trim();
  if (!text) refuse("Nothing to say.");
  locked((st) => {
    if (st.phase === "done") refuse("The run is closed.");
    talkAppend(`## ${C.owner[0].toUpperCase()}${C.owner.slice(1)} · ${hhmm()}\n\n${text}`);
  });
  say("Added. Every agent reads it at its next turn.");
}

function statusLines(st) {
  const cur = sha(C.finalPath);
  const running = !["revise", "done"].includes(st.phase);
  const out = [`Phase: ${st.phase}${running ? ` (round ${st.round} of at most ${C.maxRounds})` : ""}`,
    st.phase === "done" ? `Result: ${st.result}` : `Now: ${waitingLine(st)}`,
    `Draft: ${cur ? `${C.finalPath}  sha256 ${cur}` : "not written yet"}`];
  for (const x of C.order) {
    out.push(`  ${x.padEnd(16)} v2: ${st.agents[x].v2 ? "yes" : "no "}  signed current draft: ${signedNow(st, x, cur) ? "yes" : "no"}`);
  }
  out.push(`Conversation: ${P.talk}`);
  return out;
}

function cmdStatus() {
  say(statusLines(loadState()).join("\n"));
}

/** For the session that set the run up: block until the run closes or someone stops moving. */
function cmdWatch(maxSeconds, stallMinutes) {
  const start = Date.now();
  for (;;) {
    const st = loadState();
    let why = null;
    if (st.phase === "done") why = "the run is closed";
    else if (st.phase !== "revise" && heldMinutes(st) >= stallMinutes) {
      why = `${st.turn} has held the turn for ${heldMinutes(st)} min and may have stopped: tell ${C.owner} to type "continue" in that session`;
    } else if (st.phase === "revise" && Date.now() - start >= stallMinutes * 2 * 60_000) {
      const missing = C.order.filter((x) => !st.agents[x].v2);
      why = `step 1 has run for over ${stallMinutes * 2} min of watching without a revised report from: ${missing.join(", ")}`;
    } else if (Date.now() - start >= maxSeconds * 1000) why = "still running at the end of the watch; run watch again";
    if (why) {
      say(`WATCH: ${why}.`);
      say(statusLines(st).join("\n"));
      return;
    }
    sleepMs(5000);
  }
}

// ---------------------------------------------------------------- init

function readOptional(file, what) {
  if (!file) return "";
  file = path.resolve(file);
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) refuse(`No ${what} file at ${file}. Nothing was set up.`);
  return fs.readFileSync(file, "utf8").trim();
}

const INIT_HELP = `Set up a run folder beside the first-round reports.

  node roundtable.mjs init --dir DIR --glob PATTERN --agent "ID|HARNESS|REPORT" --agent ... [options]

  --dir DIR          the folder that holds the first-round reports (the sessions must all reach it)
  --glob PATTERN     matches the first-round reports and nothing else in the folder, e.g. 'review-*.md'
  --agent SPEC       one per taking-part session, in speaking order: "id|harness|report file".
                     The report file may be left empty if that session has not written it yet.
  --pen ID           the penholder, who alone edits the final report (default: the last --agent);
                     the penholder always speaks last
  --brief FILE       the first brief the reports were written from
  --rules FILE       markdown with ground rules for this case, added to the prompt
  --structure FILE   markdown with the final report's sections (default: a general set)
  --final NAME       file name of the final report (default final-report.md)
  --name NAME        name of the run folder inside --dir (default roundtable)
  --expect N         how many first-round reports there will be, if known
  --max-rounds N     rounds in which the draft may change, 2 to 8 (default 4)
  --owner TEXT       who asked for this, as the agents should call them (default "the user")
  --tz ZONE          time zone for the times in the record (default: this machine's)`;

function cmdInit(argv) {
  const { values: a } = parseArgs({
    args: argv,
    options: {
      dir: { type: "string" }, glob: { type: "string" }, agent: { type: "string", multiple: true },
      pen: { type: "string" }, brief: { type: "string" }, rules: { type: "string" },
      structure: { type: "string" }, final: { type: "string", default: "final-report.md" },
      name: { type: "string", default: "roundtable" }, expect: { type: "string" },
      "max-rounds": { type: "string", default: "4" }, owner: { type: "string", default: "the user" },
      tz: { type: "string" }, help: { type: "boolean", short: "h" }
    }
  });
  if (a.help) return say(INIT_HELP);
  if (!a.dir || !a.glob || !a.agent) refuse(`init needs --dir, --glob and at least two --agent.\n\n${INIT_HELP}`);
  const dir = path.resolve(a.dir);
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) refuse(`No folder at ${dir}. Nothing was set up.`);
  if (!fs.existsSync(P.template)) refuse(`prompt-template.md is missing beside ${ME}. Run init from the skill folder.`);
  const agents = {};
  let order = [];
  for (const spec of a.agent) {
    const parts = spec.split("|").map((s) => s.trim());
    if (parts.length !== 3 || !parts[0] || !parts[1]) {
      refuse(`--agent takes "<id>|<harness>|<report file>" (the report file may be left empty). Got: ${JSON.stringify(spec)}`);
    }
    const [id, harness, report] = parts;
    if (!ID_RE.test(id) || agents[id]) {
      refuse(`Agent id ${JSON.stringify(id)} must be unique: lower-case letters, digits or hyphens, at most 16 characters.`);
    }
    if (report && !fs.existsSync(path.join(dir, report))) refuse(`Report ${report} is not in ${dir}. Nothing was set up.`);
    agents[id] = { harness, report };
    order.push(id);
  }
  if (order.length < 2 || order.length > 8) refuse(`A roundtable takes two to eight agents; you named ${order.length}.`);
  const pen = a.pen ?? order.at(-1);
  if (!agents[pen]) refuse(`--pen ${pen} is not one of the agents (${order.join(", ")}).`);
  order = [...order.filter((x) => x !== pen), pen]; // the penholder speaks last
  if (!a.final.endsWith(".md") || a.final.includes(path.sep)) refuse("--final is a file name ending in .md, without a folder.");
  if (fs.existsSync(path.join(dir, a.final))) {
    refuse(`${a.final} already exists in ${dir}. Pick another --final or move the file. Nothing was set up.`);
  }
  const maxRounds = Number(a["max-rounds"]);
  if (!Number.isInteger(maxRounds) || maxRounds < 2 || maxRounds > 8) {
    refuse("--max-rounds takes 2 to 8 (round 1 is positions and the first draft; objections need a second).");
  }
  const expect = a.expect === undefined ? null : Number(a.expect);
  if (expect !== null && (!Number.isInteger(expect) || expect < order.length)) {
    refuse("--expect is the number of first-round reports: a whole number, at least the number of agents.");
  }
  let brief = "";
  if (a.brief) {
    brief = path.resolve(a.brief);
    if (!fs.existsSync(brief)) refuse(`No brief at ${brief}. Nothing was set up.`);
  }
  const rules = readOptional(a.rules, "rules");
  const structure = readOptional(a.structure, "structure") || DEFAULT_STRUCTURE;
  const run = path.join(dir, a.name);
  if (fs.existsSync(run) && fs.readdirSync(run).length) {
    refuse(`${run} already exists and is not empty. A run is never overwritten: pick another --name or move the folder. Nothing was set up.`);
  }
  fs.mkdirSync(run, { recursive: true });
  const turn = path.join(run, "turn.mjs");
  fs.copyFileSync(ME, turn);
  const cfg = { dir, order, pen, maxRounds, final: a.final, agents, glob: a.glob, brief, owner: a.owner, tz: a.tz ?? null };
  fs.writeFileSync(path.join(run, "config.json"), JSON.stringify(cfg, null, 1));

  const table = ["| Your id | Harness you run in | Your first-round report |", "|---|---|---|"];
  for (const x of order) {
    table.push(`| \`${x}\` | ${agents[x].harness} | ${agents[x].report ? `\`${agents[x].report}\`` : "the report you wrote in this session"} |`);
  }
  const ownerCap = a.owner[0].toUpperCase() + a.owner.slice(1);
  const fill = {
    DIR: dir, NAME: a.name, TURN: q(turn), FINAL: a.final, FINAL_PATH: path.join(dir, a.final),
    N_WORD: word(order.length), HARNESS_LIST: order.map((x) => agents[x].harness).join(", "),
    AGENT_TABLE: table.join("\n"), ORDER: order.map((x) => `\`${x}\``).join(", "), PEN: pen,
    MAX_ROUNDS: word(maxRounds), OWNER: a.owner, OWNER_CAP: ownerCap, GLOB: a.glob, STRUCTURE: structure,
    BRIEF_PARA: brief
      ? `The first brief still applies (its questions, its required sections, its evidence rules): \`${brief}\`. Read it again if you no longer have it in full.`
      : "The brief you worked from still applies: its questions, its required sections and its evidence rules.",
    COUNT: expect
      ? `There are ${expect}: yours and ${expect - 1} ${expect === 2 ? "other" : "others"}. If you count fewer, wait a minute and list again.`
      : "The reports of everyone in the table above must be among them; if one is missing, wait a minute and list again.",
    CASE_RULES: rules
      ? `\n### Rules for this case\n\nThese come on top of the rules above, and win where they are stricter.\n\n${rules}\n`
      : ""
  };
  let text = fs.readFileSync(P.template, "utf8");
  for (const [key, val] of Object.entries(fill)) text = text.replaceAll(`{{${key}}}`, () => val);
  const left = [...new Set(text.match(/\{\{[A-Z_]+\}\}/g) ?? [])];
  if (left.length) refuse(`The template has placeholders this script does not fill: ${left.join(", ")}`);
  const prompt = path.join(run, "PROMPT.md");
  fs.writeFileSync(prompt, text);
  say(`Run set up in ${run}`);
  say(`Order: ${order.join(", ")}. Penholder: ${pen}. The draft may change for at most ${maxRounds} rounds.`);
  say(`Read the prompt once before anyone uses it: ${prompt}`);
  say();
  say(`Paste this same line into each of the ${order.length} sessions, once every first-round report is in the folder:`);
  say();
  say(`Read ${prompt} and follow it from start to finish.`);
  say();
  say(`Where it stands:   node ${q(turn)} status`);
  say(`Add a line:        node ${q(turn)} say "<text>"`);
  say(`Wait for the end:  node ${q(turn)} watch`);
}

// ---------------------------------------------------------------- main

const USAGE = `usage: node ${path.basename(ME)} <init | revised | wait | post | say | status | watch> ...
  init --help                          set up a run folder beside the reports
  revised <id> <path to your -v2.md>   record that your revised report is written
  wait <id> [--max SECONDS]            block until it is your turn (default 240 s), or NOT YET / DONE
  post <id> <file | ->                 post your turn text and pass the turn
  say "<text>"                         add a line every agent will read
  status                               where the run stands
  watch [--max SECONDS] [--stall MIN]  block until the run closes or a session stops moving`;

function main() {
  const [sub, ...rest] = process.argv.slice(2);
  if (!sub || sub === "--help" || sub === "-h") return say(USAGE);
  if (sub === "init") return cmdInit(rest);
  if (!["revised", "wait", "post", "say", "status", "watch"].includes(sub)) refuse(`Unknown command ${JSON.stringify(sub)}.\n${USAGE}`);
  needRun();
  const { values, positionals } = parseArgs({
    args: rest, allowPositionals: true,
    options: { max: { type: "string" }, stall: { type: "string" } }
  });
  const num = (v, dflt, name) => {
    if (v === undefined) return dflt;
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0) refuse(`--${name} takes a positive number.`);
    return n;
  };
  if (sub === "say") return cmdSay(positionals.join(" "));
  if (sub === "status") return cmdStatus();
  if (sub === "watch") return cmdWatch(num(values.max, 3600, "max"), num(values.stall, 30, "stall"));
  const [agent, arg] = positionals;
  if (!agent || !C.order.includes(agent)) {
    refuse(`Unknown agent id ${JSON.stringify(agent ?? "")}. The ids in this run: ${C.order.join(", ")}.`);
  }
  if (sub === "wait") return cmdWait(agent, num(values.max, 240, "max"));
  if (!arg) refuse(sub === "revised" ? "revised takes your id and the full path to your -v2.md." : "post takes your id and the file with your turn text (or - for stdin).");
  return sub === "revised" ? cmdRevised(agent, arg) : cmdPost(agent, arg);
}

try {
  main();
} catch (e) {
  const badFlag = typeof e?.code === "string" && e.code.startsWith("ERR_PARSE_ARGS");
  if (!(e instanceof Refusal) && !badFlag) throw e;
  say(e.message);
  process.exitCode = badFlag ? 2 : e.code;
}
