// agent-collaboration plugin for OpenCode 2 (driver-side integration).
//
// OpenCode 2 replaced the V1 plugin API: a plugin now default-exports a
// definition with a stable `id` and a `setup(ctx)` function, and hooks/edits are
// registered on the domain that owns them. V1 plugin objects (`export const X =
// async (ctx) => ({ "hook.name": fn })`) do NOT run in V2 — they fail to load
// with "Plugin must export a default definition with an id and an effect or
// setup function".
//
// We export a plain definition object rather than importing `Plugin.define` from
// `@opencode/plugin`: this package is dependency-free plain JS, and the loader
// accepts `{ id, setup }` directly, so the plugin still works when the package is
// installed from git without a node_modules install step.
//
// What it registers (the V2 replacements for the V1 `config` and
// `tui.command.execute` hooks):
//   - skills:  `ctx.skill.transform` adds this package's skills/ tree.
//   - commands: `ctx.command.transform` registers `/agent-collab/<name>`, which
//     shell out to scripts/agent-companion.mjs and post the result back into the
//     session.
import { execFile } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import fs from "node:fs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(__dirname, "../..");
const COMPANION = resolve(PROJECT_ROOT, "scripts/agent-companion.mjs");
const SKILLS_DIR = resolve(PROJECT_ROOT, "skills");

// Keep a runaway worker log from flooding the session context.
const MAX_OUTPUT = 200_000;
const COMPANION_TIMEOUT_MS = 60 * 60 * 1000;

// Spawn `node` from PATH rather than `process.execPath`: plugins run inside the
// OpenCode server, where execPath is the OpenCode binary, not Node.
const NODE_BIN = () => process.env.AGENT_COLLAB_NODE_BIN || "node";

// Commands mirror the Markdown command set in commands/ so OpenCode users get the
// same surface as Claude Code / Codex. Each entry is forwarded verbatim to the
// companion CLI; the first element is the companion subcommand.
const COMMANDS = [
  {
    name: "setup",
    description: "Check worker harnesses and show readiness",
    argv: ["setup"]
  },
  {
    name: "delegate",
    description: "Delegate a task to a worker on another harness",
    argv: ["delegate"]
  },
  {
    name: "review",
    description: "Get a read-only review from another harness",
    argv: ["review"]
  },
  {
    name: "adversarial-review",
    description: "Get an adversarial review from another harness",
    argv: ["adversarial-review"]
  },
  {
    name: "review-followup",
    description: "Re-review a prior review job with focused context",
    argv: ["review-followup"]
  },
  {
    name: "recommend",
    description: "Recommend a worker for a task type",
    argv: ["recommend"]
  },
  {
    name: "status",
    description: "Show delegation jobs and their state",
    argv: ["status"]
  },
  {
    name: "result",
    description: "Show the result of a delegation job",
    argv: ["result"]
  },
  {
    name: "apply",
    description: "Apply a completed worker patch to a target tree",
    argv: ["apply"]
  },
  {
    name: "cancel",
    description: "Cancel a running delegation job",
    argv: ["cancel"]
  },
  {
    name: "gc",
    description: "Clean up stale job state, worktrees and artifacts",
    argv: ["gc"]
  },
  {
    name: "doctor",
    description: "Self-check config, harness readiness and isolation",
    argv: ["doctor"]
  },
  {
    name: "version",
    description: "Show the companion version, runtime path and state dir",
    argv: ["version"]
  }
];

// Shell-aware tokenizer: splits on whitespace but preserves quoted strings as
// single arguments with quotes stripped. Handles single and double quotes,
// escaped characters (\\", \\', \\ ), and unmatched quotes.
export function splitArgs(str) {
  const args = [];
  let current = "";
  let inQuote = false;
  let quoteChar = "";
  for (let i = 0; i < str.length; i++) {
    const c = str[i];
    if (c === "\\" && i + 1 < str.length && (str[i + 1] === '"' || str[i + 1] === "'" || str[i + 1] === "\\")) {
      current += str[++i];
    } else if (inQuote) {
      if (c === quoteChar) {
        inQuote = false;
      } else {
        current += c;
      }
    } else if (c === '"' || c === "'") {
      inQuote = true;
      quoteChar = c;
    } else if (c === " " || c === "\t" || c === "\n") {
      if (current) {
        args.push(current);
        current = "";
      }
    } else {
      current += c;
    }
  }
  if (current || inQuote) args.push(current);
  return args;
}

// Minimal frontmatter reader for skills/<id>/SKILL.md. The repository's skills use
// flat `key: value` frontmatter only; anything fancier is left in the body.
export function parseFrontmatter(text) {
  const match = String(text).match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!match) return { data: {}, body: String(text) };
  const data = {};
  for (const line of match[1].split(/\r?\n/)) {
    const kv = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (!kv) continue;
    let value = kv[2].trim();
    if (/^(['"]).*\1$/.test(value)) value = value.slice(1, -1);
    data[kv[1]] = value;
  }
  return { data, body: match[2].replace(/^\r?\n/, "") };
}

/** Read every skills/<id>/SKILL.md as an OpenCode 2 Skill.Info entry. */
export function readSkills(dir = SKILLS_DIR) {
  if (!fs.existsSync(dir)) return [];
  const skills = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const file = resolve(dir, entry.name, "SKILL.md");
    if (!fs.existsSync(file)) continue;
    const { data, body } = parseFrontmatter(fs.readFileSync(file, "utf8"));
    skills.push({
      id: data.name || entry.name,
      name: data.name || entry.name,
      description: data.description || "",
      path: file,
      content: body
    });
  }
  return skills;
}

/** Run the companion CLI and return combined output, capped for the session. */
export function runCompanion(args, cwd) {
  return new Promise((resolveRun) => {
    execFile(
      NODE_BIN(),
      [COMPANION, ...args],
      { cwd, timeout: COMPANION_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024, env: process.env },
      (error, stdout, stderr) => {
        const out = [stdout, stderr].filter((s) => s && s.trim()).join("\n");
        const text = out || (error ? `agent-collaboration failed: ${error.message}` : "(no output)");
        resolveRun(text.length > MAX_OUTPUT ? `${text.slice(0, MAX_OUTPUT)}\n… (truncated)` : text);
      }
    );
  });
}

export const AgentCollaborationPlugin = {
  id: "agent-collaboration",
  async setup(ctx) {
    const skills = readSkills();
    if (skills.length > 0) {
      // V2 has no mutable global config object, so the V1
      // `config.skills.paths.push(...)` becomes a skill transform.
      await ctx.skill.transform((editor) => {
        for (const skill of skills) {
          if (!editor.get(skill.id)) editor.add(skill);
        }
      });
    }

    await ctx.command.transform((editor) => {
      for (const command of COMMANDS) {
        editor.add({
          name: `agent-collab/${command.name}`,
          description: command.description,
          execute: async ({ sessionID, prompt, delivery }) => {
            const extra = splitArgs(prompt?.text ?? "");
            const text = await runCompanion([...command.argv, ...extra], ctx.location.directory);
            // Post the companion output back as the next user turn so the driving
            // agent sees the worker/reviewer result and can act on it.
            await ctx.session.prompt({ sessionID, text, delivery });
          }
        });
      }
    });
  }
};

export default AgentCollaborationPlugin;
