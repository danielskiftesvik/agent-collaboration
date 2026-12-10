// Stand-in for a headless agent session in roundtable orchestration tests.
// argv: <id> <new|resume> <prompt file> <reports dir>. It does what the prompt asks, the way a real session would.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const [id, , promptFile, dir] = process.argv.slice(2);
const prompt = fs.readFileSync(promptFile, "utf8");
const turn = path.join(dir, "roundtable", "turn.mjs");
const keeper = (...args) => spawnSync(process.execPath, [turn, ...args], { encoding: "utf8" });
const mode = process.env.STUB_MODE ?? "";

if (mode === `silent:${id}`) process.exit(0); // a session that ends without doing its work

const report = /exactly this file: (\S+?\.md)\./.exec(prompt);
if (report) {
  fs.writeFileSync(report[1], `# Report by ${id}\n${"finding\n".repeat(30)}`);
} else if (prompt.includes("Step 1 only")) {
  const v1 = /first-round\s+report is (\S+?\.md)\./.exec(prompt)[1];
  const v2 = v1.replace(/\.md$/, "-v2.md");
  fs.writeFileSync(v2, `## 0. What changed in v2\n${fs.readFileSync(v1, "utf8")}`);
  keeper("revised", id, v2);
} else if (prompt.includes("YOUR TURN")) {
  const file = /Write your turn text to this file:\n\s+(\S+)/.exec(prompt)[1];
  const draft = /Draft: (\S+)\s+\(sha256/.exec(prompt);
  const pen = prompt.includes(`You are ${id} (penholder)`);
  let text = `turn by ${id}`;
  if (pen && !draft) {
    fs.writeFileSync(/first draft of the final report at\n\s+(\S+)/.exec(prompt)[1], "# Final\n");
    text += "\nSIGN-OFF";
  } else if (draft && mode !== `objects:${id}`) text += "\nSIGN-OFF";
  fs.writeFileSync(file, text + "\n");
  keeper("post", id, file);
}
process.stdout.write(`done ${id}\n`);
