# agent-collaboration for OpenCode 2

Complete guide for using [agent-collaboration](https://github.com/danielskiftesvik/agent-collaboration) with [OpenCode.ai](https://opencode.ai).

**Requires OpenCode 2.x** (verified against 2.2.5). OpenCode 2 changed the plugin
API and removed the `--dir` / `--variant` CLI flags this package used in V1, so
OpenCode 1.x is not supported.

## Installation

### CLI (recommended)

```bash
# Installs into the global configuration
opencode plugin add "agent-collaboration@git+https://github.com/danielskiftesvik/agent-collaboration.git"
```

### Config file

Add agent-collaboration to the `plugins` array in your `opencode.json` / `opencode.jsonc`
(global `~/.config/opencode/` or project-level):

```json
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["agent-collaboration@git+https://github.com/danielskiftesvik/agent-collaboration.git"]
}
```

OpenCode watches configuration and hot-reloads plugins, so no restart is needed.

Verify:

```
/agent-collab/setup
```

OpenCode uses its own plugin install. If you also use Claude Code, Codex, or Antigravity,
install agent-collaboration separately for each harness.

## Usage

### Commands

| Command | Purpose |
|---|---|
| `/agent-collab/setup` | Detect worker-ready harnesses |
| `/agent-collab/doctor` | Self-check config + readiness |
| `/agent-collab/recommend --task <type>` | Pick the strongest available worker |
| `/agent-collab/delegate --worker <name> "<task>"` | Cross-harness worker task |
| `/agent-collab/review --worker <name> "<context>"` | Cross-harness review |
| `/agent-collab/adversarial-review --worker <name> "<diff>"` | "Try to break it" review |
| `/agent-collab/status [jobId]` | Job status |
| `/agent-collab/result <jobId>` | Fetch a completed artifact |
| `/agent-collab/apply <jobId>` | Apply a worker patch |

Workers: `claude`, `codex`, `agy`, `grok` (Grok Build; explicit), `opencode` (explicit), `dsh` (explicit), `qwen` (explicit/local-only).

The same package registers this repo's `skills/` tree with OpenCode 2, so
`agent-collaboration`, `collaborative-investigation`, `companion-runtime`,
`harness-prompting`, and `result-handling` are available to the agent by name.

### Shell / headless

The companion is one harness-agnostic CLI. From any shell (or when commands are unavailable):

```bash
node <plugin-dir>/scripts/agent-companion.mjs setup
node <plugin-dir>/scripts/agent-companion.mjs delegate --worker claude --driver opencode --json "fix the bug"
node <plugin-dir>/scripts/agent-companion.mjs review --worker codex --driver opencode --json "<diff>"
```

When installed via OpenCode's plugin manager, `<plugin-dir>` is under
`~/.cache/opencode/packages/.../node_modules/agent-collaboration/`.

> When driving from a **sandboxed** harness, run the companion with escalated / network-enabled
> permissions — it spawns a worker that calls an external API.

### Opencode as a worker

Other harnesses can also dispatch **to** opencode:

```bash
# From Claude Code / Codex / agy:
/agent-collab:delegate --worker opencode "implement feature X"
```

Model selection for opencode workers:

| Env var | Purpose |
|---|---|
| `AGENT_COLLAB_OPENCODE_BIN` | Override the `opencode` binary path |
| `AGENT_COLLAB_OPENCODE_MODEL` | Model in `provider/model` format (e.g. `anthropic/claude-sonnet-4-20250514`), optionally with a variant: `provider/model#high` |
| `AGENT_COLLAB_OPENCODE_MODEL_REVIEW` | Reviewer-only model; generic `_MODEL` wins if both set |
| `AGENT_COLLAB_OPENCODE_VARIANT` | Reasoning effort (`high`, `max`, `minimal`). Folded into `--model provider/model#variant`; requires a model pin |
| `AGENT_COLLAB_OPENCODE_VARIANT_REVIEW` | Reviewer-only variant; generic `_VARIANT` wins if both set |

Or pin standing models in `.agent-collab.json` at your repo root (see main README):

```json
{
  "workers": {
    "opencode": { "reviewer": { "model": "anthropic/claude-sonnet-4-20250514", "effort": "high" } }
  }
}
```

Opencode is **always explicit** in `recommend` — never auto-selected as a default worker.

## Updating

OpenCode installs agent-collaboration through a git-backed package spec and can pin the
resolved commit. Refresh it with:

```bash
opencode plugin update "agent-collaboration@git+https://github.com/danielskiftesvik/agent-collaboration.git"
```

If `plugin update` reports **"Plugin is not configured"** (common when the spec was added
by hand to `opencode.json`), reinstall it explicitly:

```bash
opencode plugin remove "agent-collaboration@git+https://github.com/danielskiftesvik/agent-collaboration.git"
opencode plugin add   "agent-collaboration@git+https://github.com/danielskiftesvik/agent-collaboration.git"
```

When upgrading across **0.14.0**, also clear the resolved package cache. OpenCode caches the
git checkout, so a stale 0.13.x copy keeps failing with
`Plugin package has no server, GUI, or TUI entrypoint` until it is removed:

```bash
rm -rf ~/.cache/opencode/npm/git-agent-collaboration-*
opencode reload
```

`opencode plugin list` then shows the installed commit under `VERSION` (for example
`8b5580f`) instead of `-`.

To pin a specific version, use a branch or tag:

```json
{
  "plugins": ["agent-collaboration@git+https://github.com/danielskiftesvik/agent-collaboration.git#v0.14.0"]
}
```

## How It Works

The package exposes one entrypoint, `package.json` `exports["."]`, which default-exports
an OpenCode 2 plugin definition:

```js
export default {
  id: "agent-collaboration",
  async setup(ctx) { ... }
}
```

`setup(ctx)` replaces the two V1 hooks the package used to register:

| V1 | V2 |
|---|---|
| `config` hook mutating `config.skills.paths` | `ctx.skill.transform(editor => editor.add(skill))` for every `skills/*/SKILL.md` |
| `tui.command.execute` intercepting typed text | `ctx.command.transform(editor => editor.add({ name, execute }))` registering `/agent-collab/*` |

Each command executes `scripts/agent-companion.mjs` with argv (no shell interpolation)
in the session's directory, then posts the companion output back with
`ctx.session.prompt`.

Cross-harness dispatches create an isolated git worktree, spawn the target harness
unattended (`opencode run --format json --auto --model <provider/model#variant> ...`
when opencode is the worker), monitor it, and collect validated artifacts. The driver
applies the patch.

Because OpenCode 2 takes the project directory from the process cwd, the companion
spawns opencode workers with `cwd` set to the job worktree and passes no `--dir` flag.

### Known opencode limitations

- No `--exclude-tools` flag — write safety is via worktree isolation + breach detection.
- Reviewers still get `--auto` (no per-role tool gating on the CLI).
- `--variant` no longer exists, so an effort pin without a model pin is ignored (with a
  one-time warning): V2 cannot express "default model at effort".

### Tool mapping

When skills or prompts request actions, on OpenCode 2 these resolve to:

- "Create a todo" / "mark complete in todo list" → `todowrite` (todos are off by
  default in V2; enable with `{"experimental": {"todo": true}}`)
- Subagent / general-purpose task → OpenCode's `subagent` tool
- "Invoke a skill" → OpenCode's native `skill` tool
- "Read a file" → `read`
- "Create a file" / "edit a file" → `write`, `edit`
- "Run a shell command" → `shell`
- "Search file contents" / "find files by name" → `grep`, `glob`
- "Fetch a URL" → `webfetch`

Permission actions use the same V2 names (`shell`, `edit`, `subagent`, `websearch`);
see the [V2 permissions guide](https://opencode.ai/v2/docs/permissions).

## Troubleshooting

### Plugin not loading

1. `opencode plugin list` — a loaded plugin shows its **ID** (`agent-collaboration`),
   not `-`
2. Check the server log: `grep "failed to load plugin" ~/.local/share/opencode/log/opencode.log`
3. Verify the `plugins` entry in your `opencode.json` / `opencode.jsonc`
4. Confirm the version: `opencode --version` must report `v2.x`

A V1-shaped plugin fails with:

```
PluginModule.LoadError: Plugin must export a default definition with an id and an
effect or setup function. (cause: SchemaError(Missing key at ["default"]))
```

That means OpenCode is loading a version of this package older than 0.14.0.

### "Plugin entrypoint not found"

OpenCode 2 resolves a package plugin through `exports["."]`. If you see this, the
resolved package is stale — update it:

```bash
opencode plugin update "agent-collaboration@git+https://github.com/danielskiftesvik/agent-collaboration.git"
```

If that does not help, `opencode plugin remove <spec>` and `opencode plugin add <spec>` again.

### Commands not appearing

1. Confirm the plugin loaded (see above)
2. List the registry for the project:

   ```bash
   opencode api get "/api/command?location%5Bdirectory%5D=$PWD"
   ```

   `/agent-collab/*` entries should be present.
3. Fall back to the shell companion (see [Shell / headless](#shell--headless))

### Windows install issues

Some Windows OpenCode builds have upstream installer issues with git-backed
plugin specs, including cache paths for `git+https` URLs and Bun not finding
`git.exe` even when it works in a normal terminal. If OpenCode cannot install
the plugin, try installing with system npm and pointing OpenCode at the local
package:

```powershell
npm install agent-collaboration@git+https://github.com/danielskiftesvik/agent-collaboration.git --prefix "$HOME\.config\opencode"
```

Then use the installed package path in `opencode.json`:

```json
{
  "plugins": ["~/.config/opencode/node_modules/agent-collaboration"]
}
```

### Worker harness not found

1. Run `/agent-collab/setup` — it reports which CLIs are worker-ready
2. Ensure `claude`, `codex`, `agy`, `grok` (Grok Build), and/or `opencode` are on your `PATH`
3. For `qwen`: local LM Studio must be running at the configured base URL

## Getting Help

- Report issues: https://github.com/danielskiftesvik/agent-collaboration/issues
- Main documentation: https://github.com/danielskiftesvik/agent-collaboration
- OpenCode docs: https://opencode.ai/v2/docs/
