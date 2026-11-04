# Installing agent-collaboration for OpenCode 2

## Prerequisites

- [OpenCode.ai](https://opencode.ai) **2.x** (verified against 2.2.5)
- Node ≥ 20
- Worker CLIs you want to delegate to, on your `PATH` (`claude`, `codex`, `agy`, `grok` / Grok Build, `dsh` / DeepSeek Harness, and/or `opencode`)

> OpenCode 1.x is not supported. V2 changed the plugin API and removed the `--dir`
> and `--variant` CLI flags this package relied on.

## Installation

### CLI (recommended)

```bash
opencode plugin add "agent-collaboration@git+https://github.com/danielskiftesvik/agent-collaboration.git"
```

`opencode plugin add` writes to the global configuration. For a project-local
install, use the config file instead.

### Config file

Add agent-collaboration to the `plugins` array in your `opencode.json` / `opencode.jsonc`
(global `~/.config/opencode/` or project-level):

```json
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["agent-collaboration@git+https://github.com/danielskiftesvik/agent-collaboration.git"]
}
```

OpenCode hot-reloads configuration and plugins; no restart is needed.

Verify:

```
/agent-collab/setup
```

OpenCode uses its own plugin install. If you also use Claude Code, Codex, or
another harness, install agent-collaboration separately for each one.

## Usage

```
/agent-collab/setup
/agent-collab/delegate --worker claude "implement feature X"
/agent-collab/review --worker codex "<diff or context>"
/agent-collab/recommend --task hard-debug
```

The plugin also registers this package's `skills/` tree, so the collaboration
skills are available to the agent by name.

## Updating

```bash
opencode plugin update "agent-collaboration@git+https://github.com/danielskiftesvik/agent-collaboration.git"
```

If that reports **"Plugin is not configured"**, reinstall the spec explicitly:

```bash
opencode plugin remove "agent-collaboration@git+https://github.com/danielskiftesvik/agent-collaboration.git"
opencode plugin add   "agent-collaboration@git+https://github.com/danielskiftesvik/agent-collaboration.git"
```

Upgrading across **0.14.0** also needs the cached git checkout cleared, or OpenCode keeps
loading the 0.13.x package:

```bash
rm -rf ~/.cache/opencode/npm/git-agent-collaboration-*
opencode reload
```

To pin a specific version:

```json
{
  "plugins": ["agent-collaboration@git+https://github.com/danielskiftesvik/agent-collaboration.git#v0.14.0"]
}
```

## Troubleshooting

### Plugin not loading

1. `opencode plugin list` — a loaded plugin shows its ID (`agent-collaboration`), not `-`
2. Check the log: `grep "failed to load plugin" ~/.local/share/opencode/log/opencode.log`
3. Verify the `plugins` line in your `opencode.json` / `opencode.jsonc`
4. Confirm `opencode --version` reports `v2.x`

If the log says `Plugin must export a default definition with an id and an effect
or setup function`, you are running a package version from before 0.14.0 (the V1
plugin shape). Update with `opencode plugin update`.

### "Plugin entrypoint not found"

OpenCode 2 resolves a package plugin through `exports["."]`. A stale resolved
package produces this. Update or reinstall:

```bash
opencode plugin update "agent-collaboration@git+https://github.com/danielskiftesvik/agent-collaboration.git"
```

### Commands not appearing

```bash
opencode api get "/api/command?location%5Bdirectory%5D=$PWD"
```

`/agent-collab/*` entries should be listed.

### Windows install issues

Some Windows OpenCode builds have upstream installer issues with git-backed
plugin specs. If OpenCode cannot install the plugin, try installing with system
npm and pointing OpenCode at the local package:

```powershell
npm install agent-collaboration@git+https://github.com/danielskiftesvik/agent-collaboration.git --prefix "$HOME\.config\opencode"
```

Then use the installed package path in `opencode.json`:

```json
{
  "plugins": ["~/.config/opencode/node_modules/agent-collaboration"]
}
```

## Getting Help

- Report issues: https://github.com/danielskiftesvik/agent-collaboration/issues
- Full documentation: https://github.com/danielskiftesvik/agent-collaboration/blob/main/docs/README.opencode.md
