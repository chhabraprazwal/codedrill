# CodeDrill Antigravity Plugin

Self-contained Antigravity plugin bundling CodeDrill's non-blocking lifecycle hooks, auto-starting local daemon, MCP App interactive drill canvas (`ui://codedrill/canvas`), and `/drill-status` skill.

## Contents

- `plugin.json` — Antigravity plugin manifest
- `hooks.json` — Non-blocking telemetry hooks (`SessionStart`, `PreInvocation`, `PreToolUse`, `PostToolUse`, `PostInvocation`, `Stop`, all `timeout: 3`, invoking `dist/hook-shim.mjs`)
- `mcp_config.json` — Registers `@codedrill/mcp-server` (`codedrill_mcp` via `dist/mcp-server.mjs`)
- `dist/` — Self-contained esbuild bundles (`hook-shim.mjs`, `daemon.mjs`, `mcp-server.mjs`) and single-file UI canvas (`ui/index.html`)
- `skills/drill-status/SKILL.md` — `/drill-status` skill
- `assets/logo.svg` — Plugin icon
