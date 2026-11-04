// OpenCode 2 plugin contract tests.
//
// The plugin is plain JS with node-builtin imports only, so it can be exercised
// without an OpenCode install. `setup` is driven against a fake V2 plugin context
// that mimics `ctx.skill.transform` / `ctx.command.transform`.
import { test } from "node:test";
import assert from "node:assert/strict";

import plugin, {
  AgentCollaborationPlugin,
  parseFrontmatter,
  readSkills,
  runCompanion,
  splitArgs
} from "../.opencode/plugins/agent-collaboration.js";

function fakeCtx(directory = "/tmp/project") {
  const skills = [];
  const commands = [];
  const prompts = [];
  return {
    location: { directory },
    skill: {
      transform: async (cb) => cb({ get: (id) => skills.find((s) => s.id === id), add: (s) => skills.push(s) })
    },
    command: { transform: async (cb) => cb({ add: (c) => commands.push(c) }) },
    session: { prompt: async (p) => prompts.push(p) },
    skills,
    commands,
    prompts
  };
}

test("exports a v2 plugin definition (id + setup), and a default export", () => {
  // OpenCode 2 rejects the V1 shape with "Plugin must export a default definition
  // with an id and an effect or setup function".
  assert.equal(plugin, AgentCollaborationPlugin);
  assert.equal(plugin.id, "agent-collaboration");
  assert.equal(typeof plugin.setup, "function");
});

test("parseFrontmatter reads flat skill frontmatter and keeps the body", () => {
  const { data, body } = parseFrontmatter("---\nname: demo\ndescription: \"A demo skill\"\n---\n\n# Demo\n");
  assert.equal(data.name, "demo");
  assert.equal(data.description, "A demo skill");
  assert.match(body, /^# Demo/);
});

test("parseFrontmatter tolerates a file without frontmatter", () => {
  const { data, body } = parseFrontmatter("# No frontmatter\n");
  assert.deepEqual(data, {});
  assert.equal(body, "# No frontmatter\n");
});

test("readSkills exposes every skills/<id>/SKILL.md as a Skill.Info", () => {
  const skills = readSkills();
  assert.ok(skills.length >= 5, "repository skills are discovered");
  for (const skill of skills) {
    assert.ok(skill.id, "id");
    assert.ok(skill.name, "name");
    assert.ok(skill.description, `description for ${skill.id}`);
    assert.match(skill.path, /SKILL\.md$/);
    assert.ok(skill.content.length > 0, `content for ${skill.id}`);
  }
});

test("setup registers skills and /agent-collab commands on the v2 context", async () => {
  const ctx = fakeCtx();
  await plugin.setup(ctx);

  assert.ok(ctx.skills.length >= 5, "skills registered via ctx.skill.transform");
  const ids = ctx.skills.map((s) => s.id);
  assert.ok(ids.includes("agent-collaboration"));
  assert.equal(new Set(ids).size, ids.length, "no duplicate skill ids");

  const names = ctx.commands.map((c) => c.name);
  for (const name of ["setup", "delegate", "review", "adversarial-review", "recommend", "status", "result"]) {
    assert.ok(names.includes(`agent-collab/${name}`), `command /agent-collab/${name}`);
  }
  for (const command of ctx.commands) {
    assert.ok(command.description, `description for ${command.name}`);
    assert.equal(typeof command.execute, "function");
  }
});

test("setup is idempotent-ish: an existing skill id is not re-added", async () => {
  const ctx = fakeCtx();
  await plugin.setup(ctx);
  const first = ctx.skills.length;
  // A second transform pass over the same editor state must not duplicate.
  await ctx.skill.transform((editor) => {
    for (const skill of readSkills()) {
      if (!editor.get(skill.id)) editor.add(skill);
    }
  });
  assert.equal(ctx.skills.length, first);
});

test("splitArgs keeps quoted briefs as one argument", () => {
  assert.deepEqual(splitArgs('--worker claude "implement feature X"'), [
    "--worker",
    "claude",
    "implement feature X"
  ]);
  assert.deepEqual(splitArgs("--focus 'error handling' --worker codex"), [
    "--focus",
    "error handling",
    "--worker",
    "codex"
  ]);
  assert.deepEqual(splitArgs("a\\\"b c"), ['a"b', "c"]);
});

test("runCompanion spawns the companion via node with argv (no shell interpolation)", async () => {
  const text = await runCompanion(["version", "--json"], process.cwd());
  const parsed = JSON.parse(text);
  assert.equal(parsed.name, "agent-collaboration");
  assert.match(parsed.runtimePath, /agent-companion\.mjs$/);
});

test("a command execute hands the companion output back to the session", async () => {
  const ctx = fakeCtx(process.cwd());
  await plugin.setup(ctx);
  const command = ctx.commands.find((c) => c.name === "agent-collab/version");
  assert.ok(command, "/agent-collab/version is registered");

  await command.execute({ sessionID: "ses_test", prompt: { text: "--json" }, delivery: "steer" });

  assert.equal(ctx.prompts.length, 1, "one prompt posted back");
  assert.equal(ctx.prompts[0].sessionID, "ses_test");
  assert.equal(ctx.prompts[0].delivery, "steer", "delivery is forwarded");
  const parsed = JSON.parse(ctx.prompts[0].text);
  assert.equal(parsed.name, "agent-collaboration");
});
