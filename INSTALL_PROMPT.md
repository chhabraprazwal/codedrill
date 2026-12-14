# CodeDrill — 1-Prompt Universal Install

Copy and paste the prompt below directly into **Google Antigravity**, **Claude Code**, or **OpenAI Codex**. Your agent will clone, build, wire its own lifecycle hooks and MCP server, start the local daemon, and verify everything automatically.

---

```text
Install and configure CodeDrill (https://github.com/chhabraprazwal/codedrill.git) on my machine so it turns AI coding agent wait time into interactive codebase micro-drills.

Follow these exact steps:

1. Check prerequisites:
   - Verify Node.js v24.14.1+ (`node -v`), npm 11+ (`npm -v`), and Git (`git --version`). If Node.js is older than v24, stop and tell me to upgrade Node.js first.

2. Clone and build into `~/.codedrill/repo`:
   - If `~/.codedrill/repo` does not exist, run:
     `git clone https://github.com/chhabraprazwal/codedrill.git ~/.codedrill/repo`
   - Otherwise, pull the latest changes in `~/.codedrill/repo`.
   - Checkout branch `feat/codedrill-v1` (or the repository default branch if `main` has merged it).
   - Inside `~/.codedrill/repo`, run:
     `npm install && npm run build && npm run bundle:plugin`

3. Configure for whichever agent harness you are currently running in:

   - **If you are Google Antigravity**:
     - Run `node bin/codedrill.mjs --no-open` inside `~/.codedrill/repo`.
     - This installs the self-contained plugin bundle (`plugin.json`, `hooks.json`, `mcp_config.json`, `skills/drill-status/SKILL.md`, and `dist/{hook-shim.mjs,daemon.mjs,mcp-server.mjs,ui/index.html}`) into `~/.gemini/config/plugins/codedrill` and starts the background daemon on `http://127.0.0.1:48210` with a demo drill pack seeded.

   - **If you are Claude Code**:
     - Merge lifecycle hooks into `~/.claude/settings.json` (preserving all existing settings) pointing to the bundled hook shim at `~/.codedrill/repo/plugins/antigravity/dist/hook-shim.mjs` with `--agent claude-code` and `--event <SessionStart|PreToolUse|PostToolUse|Stop>` (timeout 3s).
     - Register the MCP server `codedrill_mcp` running `node ~/.codedrill/repo/plugins/antigravity/dist/mcp-server.mjs` with env `CODEDRILL_DAEMON_URL=http://127.0.0.1:48210`.
     - Start the daemon in the background via `node bin/codedrill.mjs --no-install --no-open`.

   - **If you are OpenAI Codex**:
     - Merge lifecycle hooks into `~/.codex/hooks.json` (preserving existing hooks) invoking `node ~/.codedrill/repo/plugins/antigravity/dist/hook-shim.mjs --agent codex --event <SessionStart|PreToolUse|PostToolUse|Stop>`.
     - Add an `[mcp_servers.codedrill_mcp]` entry in `~/.codex/config.toml` running `node` with args `["~/.codedrill/repo/plugins/antigravity/dist/mcp-server.mjs"]` (expanded to the absolute home path) and `env = { CODEDRILL_DAEMON_URL = "http://127.0.0.1:48210" }`.
     - Start the daemon in the background via `node bin/codedrill.mjs --no-install --no-open`.

4. Verify the live installation:
   - Check `GET http://127.0.0.1:48210/api/health` returns HTTP 200 with `"status":"ok"`.
   - Check `GET http://127.0.0.1:48210/api/drills/pending` returns HTTP 200 with a ready micro-drill (if `drill` is null, call `POST http://127.0.0.1:48210/api/demo/seed?force=1` and re-check).
   - Report the exact verification results and give me the clickable local UI link `http://127.0.0.1:48210`.
```
