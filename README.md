# CodeDrill

> Turn AI coding agent wait time into 30–90 second interactive micro-drills built directly from your own live diffs, and track what you actually understand with a private Comprehension Debt Map.

## 1-Step Quick Start

No manual daemon management, no PATH linking, and no config editing required.

> **Fastest option (1-Prompt Agent Setup):** Copy-paste [INSTALL_PROMPT.md](./INSTALL_PROMPT.md) into **Google Antigravity**, **Claude Code**, or **OpenAI Codex** and let your agent install, configure hooks + MCP, and verify CodeDrill automatically.

### Option A: One Command Locally

Requires [Node.js](https://nodejs.org/) `v24.14.1+` and [Git](https://git-scm.com/):

```bash
npm install && npm start
# or, when linked/published:
npx codedrill
```

That single command builds the self-contained plugin bundle (if needed), installs it into `~/.gemini/config/plugins/codedrill`, starts the local background sidecar daemon on `127.0.0.1:48210` with a ready-to-play sample drill, and opens **`http://127.0.0.1:48210`** in your browser. Pass `--no-open` or `--no-install` to skip either step.

### Option B: 1-Click Antigravity Plugin

Load the self-contained plugin folder at `plugins/antigravity/` (or `~/.gemini/config/plugins/codedrill`) in Antigravity. Everything is bundled inside `plugins/antigravity/dist/`—the `SessionStart` hook and MCP server automatically start the local daemon in the background on first use.

---

## The Problem: Agent Wait-Time Doomscrolling and Comprehension Debt

Picture a typical afternoon with an AI coding agent. You ask the agent to add retry backoff to your payment webhook handler, update the database migration, and run the test suite. The agent starts working—reading files, editing code, and running tests—which takes 45 seconds to 3 minutes.

What do you do during those 90 seconds? Most developers alt-tab to Slack, email, or a news feed. When the agent finishes, you switch back, skim a 250-line diff (a line-by-line summary of what changed in your files), see that the tests are green, and click **Accept**.

Do that twenty times a day and two quiet problems compound:

1. **Context-switch tax**: Every brief trip to another app breaks your mental model of the codebase.
2. **Comprehension debt**: Lines of code are landing in your repository faster than you are building a mental model of how they behave. Everything feels fast—until an incident hits production at 2 a.m. in a concurrency path or authentication boundary that an agent wrote last Tuesday and nobody truly read.

## The Solution

**CodeDrill** is a local-first sidecar (a lightweight background process running alongside your editor) that observes your AI coding agent's lifecycle without ever blocking it. Whenever the agent edits a file, CodeDrill quietly inspects the real diff, scrubs any secrets, scores the change for comprehension risk, and pre-generates a short, zero-typing interactive exercise—a **micro-drill**—grounded in those exact lines of code.

The next time your agent enters a long wait (such as running tests or delegating to a subagent), CodeDrill surfaces a single 30–90 second drill in your browser or directly inside an interactive editor panel via the [Model Context Protocol (MCP)](https://modelcontextprotocol.io/)—an open standard that lets AI tools expose data and interactive UI panels to host applications. The moment the agent finishes, CodeDrill performs a **Graceful Instant Interrupt**: it softly dims the drill, preserves your partial progress, and hands focus back to your agent's results.

Every answer you submit updates a private, local **Comprehension Debt Map** stored in [SQLite](https://www.sqlite.org/) (a single-file embedded database on your machine) and scheduled with the [SuperMemo SM-2](https://www.supermemo.com/en/blog/application-of-a-computer-to-improve-the-results-obtained-in-working-with-the-supermemo-method) spaced-repetition algorithm (a scheduling formula that brings back concepts you missed after 24 hours, then 3 days, then progressively longer intervals as you master them).

### Six Zero-Typing Micro-Drill Archetypes

All drills are designed to be answered with mouse clicks, drag-to-reorder, or single keystrokes (`1`–`6`, `↑`/`↓`, `Enter`, `Space`, `Esc`)—no typing required:

| Archetype | What You Practice |
| :--- | :--- |
| **`execution_order`** | Drag or step-reorder 3–6 runtime execution steps into the exact sequence they occur in your modified code. |
| **`execution_tracer`** | Trace a concrete input through a 6–12 line modified snippet and pick the resulting output or state. |
| **`invariant_hunter`** | Inspect clickable lines of a modified function to spot a violated invariant—or choose **Invariant Holds (No Defect)** (at least 25–30% of drills are clean code to prevent false-positive bias). |
| **`blast_radius_picker`** | Given a changed symbol signature, select which callers, tests, or sibling modules are impacted. |
| **`diff_intent_match`** | Match compact diff hunks to their true behavioral effects. |
| **`edge_case_toggle`** | Toggle boundary inputs (nulls, empty arrays, boundary timestamps) and predict whether the code passes cleanly, fails, or throws. |

When you finish all pending drills, CodeDrill transitions to an **"All Caught Up" Outro Screen** featuring an interactive, color-coded **Diff Architecture Diagram** (green for **Added**, amber for **Updated**, red for **Deleted** files) showing how your agent's changes connect across layers.

## Architecture

CodeDrill runs entirely on `127.0.0.1` (your local loopback interface, unreachable from the network). It is organized as an [npm workspaces](https://docs.npmjs.com/cli/v11/using-npm/workspaces) monorepo with seven packages and a self-contained Antigravity plugin bundle built with [esbuild](https://esbuild.github.io/).

### System Components

```mermaid
flowchart TD
    AG["Antigravity Agent Host"] -->|"Lifecycle hooks (stdin JSON)"| SHIM["@codedrill/hook-shim (hook-shim.mjs)"]
    SHIM -->|"Non-blocking HTTP POST (50ms timeout, fail-open)"| DAEMON["@codedrill/daemon (127.0.0.1:48210)"]
    SHIM -.->|"Safe stdout JSON: allow / empty object"| AG
    SHIM -.->|"SessionStart auto-start if offline"| DAEMON

    subgraph Sidecar["Local Sidecar Daemon (@codedrill/daemon)"]
        DAEMON --> SM["Session Wait-State Machine"]
        DAEMON --> PQ["Debounced Pre-Warm Queue"]
        DAEMON --> DB["SQLite Store (node:sqlite)"]
    end

    PQ --> HARV["@codedrill/diff-harvester (Git diff + Scope Slicer + Risk Scorer + Secret Redactor)"]
    HARV --> ENG["@codedrill/drill-engine (Gemini Flash / Ollama / Offline Synthesizer + Verifier)"]
    ENG -->|"Schema-verified MicroDrill"| DB

    SM -->|"WebSocket ws://127.0.0.1:48210/ws"| UI["@codedrill/ui-canvas (React + Vite Single-File App)"]
    DAEMON -->|"HTTP REST /api/* & static UI at /"| UI
    DAEMON <-->|"HTTP REST /api/* (auto-starts daemon if offline)"| MCP["@codedrill/mcp-server (mcp-server.mjs)"]
    MCP -->|"MCP App ui://codedrill/canvas"| AG
```

### Wait-Time Lifecycle & Graceful Instant Interrupt

```mermaid
sequenceDiagram
    participant Agent as Antigravity Agent
    participant Shim as hook-shim.mjs
    participant Daemon as Sidecar Daemon
    participant Intel as Harvester + Drill Engine
    participant UI as UI Canvas / MCP App

    Agent->>Shim: PostToolUse (edit_file)
    Shim-->>Agent: {} (immediate, fail-open)
    Shim->>Daemon: POST /api/events (FILE_MUTATED)
    Daemon->>Intel: Debounced pre-warm (2s)
    Intel->>Intel: Slice scope, redact secrets, score risk, generate & verify drill
    Intel-->>Daemon: Store MicroDrill in SQLite

    Agent->>Shim: PreInvocation / PreToolUse (run_command: npm test)
    Shim-->>Agent: {"decision":"allow"}
    Shim->>Daemon: POST /api/events (TURN_START / TOOL_START)
    Daemon->>Daemon: Wait timer >= 12s (or immediate for slow commands / subagents)
    Daemon->>UI: WS SHOW_DRILL (highest-risk or due SM-2 drill)

    UI->>Daemon: POST /api/drills/:id/result
    Daemon->>Daemon: Update SQLite mastery & SM-2 schedule
    Daemon->>UI: WS DRILL_RECORDED (updated streak & Comprehension Debt Map)

    Agent->>Shim: Stop (fullyIdle: true)
    Shim-->>Agent: {} (never "continue")
    Shim->>Daemon: POST /api/events (AGENT_STOP)
    Daemon->>UI: WS AGENT_COMPLETED (dim drill, preserve progress, show "Agent Ready")
```

### Monorepo Layout

- `bin/codedrill.mjs`: One-command quickstart CLI (`npm start` / `npx codedrill`) that builds, installs the self-contained plugin bundle, auto-starts the daemon with a playable demo drill, and opens the UI.
- `packages/shared` (`@codedrill/shared`): Canonical [TypeScript](https://www.typescriptlang.org/) types and [Zod](https://zod.dev/) runtime validation schemas for normalized events, all 5 `MicroDrill` variants, REST payloads, and [WebSocket (RFC 6455)](https://datatracker.ietf.org/doc/html/rfc6455) messages.
- `packages/hook-shim` (`@codedrill/hook-shim`, bin `codedrill-hook`): Ultra-fast, fail-open lifecycle hook shim. Enforces a strict 50 ms HTTP timeout via `AbortSignal.timeout(50)`, auto-starts the local daemon fire-and-forget on `SessionStart` if offline, and guarantees safe stdout responses (`{"decision":"allow"}` for `PreToolUse`, `{}` for `Stop` and all other events) even on malformed stdin.
- `packages/diff-harvester` (`@codedrill/diff-harvester`): Extracts [Git](https://git-scm.com/) diff hunks and enclosing function/class scopes (5–16 lines) for TypeScript/JavaScript, Python, and Go; scores comprehension risk (`0`–`100`, automatically skipping lockfiles, snapshots, and formatting-only diffs); and redacts `.env` files, API keys, JWTs, private keys, and high-entropy secrets to `[REDACTED_SECRET]` before any snippet leaves the harvester.
- `packages/drill-engine` (`@codedrill/drill-engine`): Generates diff-grounded drills using the [Gemini API](https://ai.google.dev/gemini-api/docs) (Gemini Flash structured JSON when `GEMINI_API_KEY` is set), [Ollama](https://ollama.com/) (when `OLLAMA_URL` is set), or a deterministic offline diff-grounded synthesizer fallback. Every drill passes a deterministic verification gate (Zod schema, line-number bounds, unique options, `<= 60` word explanation) before storage. Also exports the pure [SuperMemo SM-2](https://www.supermemo.com/en/blog/application-of-a-computer-to-improve-the-results-obtained-in-working-with-the-supermemo-method) interval calculator.
- `packages/daemon` (`@codedrill/daemon`, bin `codedrill-daemon`): Local HTTP + WebSocket server (powered by [Node.js](https://nodejs.org/) `http` and [ws](https://github.com/websockets/ws)) with built-in [`node:sqlite`](https://nodejs.org/api/sqlite.html) persistence, session wait-state machine, debounced pre-warm queue, REST API, and static hosting for the UI canvas.
- `packages/ui-canvas` (`@codedrill/ui-canvas`): Interactive micro-drill canvas and Comprehension Debt Map built with [React](https://react.dev/), [Vite](https://vite.dev/), [Tailwind CSS](https://tailwindcss.com/), [Framer Motion](https://motion.dev/), [Lucide](https://lucide.dev/), and [`@modelcontextprotocol/ext-apps`](https://github.com/modelcontextprotocol/ext-apps), bundled into a single portable HTML file with [vite-plugin-singlefile](https://github.com/richardtallent/vite-plugin-singlefile).
- `packages/mcp-server` (`@codedrill/mcp-server`, bin `codedrill-mcp`): Local stdio MCP server built with [`@modelcontextprotocol/sdk`](https://github.com/modelcontextprotocol/typescript-sdk) that auto-starts the local daemon on demand and exposes `get_pending_drill`, `get_comprehension_debt_summary`, `record_drill_result`, and the `ui://codedrill/canvas` interactive MCP App resource.
- `plugins/antigravity/`: Self-contained Antigravity plugin bundle (`plugin.json`, `hooks.json`, `mcp_config.json`, `skills/drill-status/SKILL.md`, and bundled `dist/{hook-shim.mjs,daemon.mjs,mcp-server.mjs,ui/index.html}`).
- `tests/`: Automated end-to-end verification suites (`tests/e2e/`) and multi-language fixtures (`tests/fixtures/`) run with [Vitest](https://vitest.dev/).

## Safety & Privacy Guarantees

- **Localhost-only binding**: The daemon binds exclusively to `127.0.0.1` and never exposes a network-accessible socket.
- **Fail-open hooks**: `codedrill-hook` enforces a 50 ms HTTP timeout and always exits `0` with safe stdout (`{"decision":"allow"}` for `PreToolUse`, `{}` for `Stop` and all other events). An offline daemon can never stall or block your agent.
- **Mandatory secret redaction**: `.env` files are skipped completely, and `TRW_` canary tokens, API keys, JWTs, bearer tokens, connection strings, and private key blocks are scrubbed to `[REDACTED_SECRET]` inside `@codedrill/diff-harvester` before reaching any drill generator or database. CodeDrill's secret redaction and MCP server boundary are validated with **[`tripwire-mcp`](https://github.com/chhabraprazwal/tripwire-mcp)** (zero leakage across diff harvesting and drill generation).
- **Private comprehension metrics**: Your drill history and Comprehension Debt Map remain strictly in your local SQLite database (`~/.codedrill/state.db`) and are never reported externally.

> **Want runtime secret-exfiltration protection across *all* your MCP servers?** Pair CodeDrill with **[`tripwire-mcp`](https://github.com/chhabraprazwal/tripwire-mcp)** for sub-millisecond (`<0.35 ms`) runtime containment, planted honeytokens (decoy credentials that trigger an instant alert if touched), and taint-tracked egress protection (tracking sensitive values across tool calls to block even Base64, hex, URL-encoded, or sliced secret smuggling) across every MCP server your coding agent connects to.

---

## Developing from Source & Reproducing Verification Results

### Prerequisites

- **[Node.js](https://nodejs.org/)**: `v24.14.1` or newer (required for built-in [`node:sqlite`](https://nodejs.org/api/sqlite.html) and native `AbortSignal.timeout`)
- **npm**: `v11.0.0` or newer (ships with Node.js 24; used for npm workspaces)
- **[Git](https://git-scm.com/)**: `v2.30` or newer (for diff harvesting)

Verify your environment:

```bash
node -v   # v24.14.1+
npm -v    # 11.x+
git --version
```

### Build, Bundle & Typecheck

From the repository root (`codedrill/`):

```bash
npm install
npm run build
npm run bundle:plugin
npm run typecheck
```

### Optional Environment Variables

| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `CODEDRILL_PORT` | `48210` | Local TCP port for the HTTP + WebSocket daemon (`127.0.0.1` only). |
| `CODEDRILL_DB_PATH` | `~/.codedrill/state.db` | Path to the local SQLite database file. |
| `CODEDRILL_WARMUP_MS` | `12000` | Milliseconds of agent wait time before surfacing a drill (slow commands & subagents surface immediately). |
| `CODEDRILL_DEBOUNCE_MS` | `2000` | Debounce window in milliseconds for `FILE_MUTATED` pre-warm jobs. |
| `CODEDRILL_SEED_DEMO` | *(unset)* | Set to `1` to seed a sample playable drill when the database is empty. |
| `CODEDRILL_AUTO_START` | *(enabled)* | Set to `0` to disable automatic daemon spawning from `SessionStart` and `mcp-server`. |
| `GEMINI_API_KEY` | *(unset)* | Enables [Gemini API](https://ai.google.dev/gemini-api/docs) (Gemini Flash) drill generation; falls back offline if unset. |
| `OLLAMA_URL` | *(unset)* | Local [Ollama](https://ollama.com/) endpoint (e.g., `http://127.0.0.1:11434`) for local LLM drill generation. |
| `CODEDRILL_DAEMON_URL` | `http://127.0.0.1:48210` | Daemon base URL used by `@codedrill/mcp-server`. |

### Run Tests & Reproduce All 4 Phase Exit Gates

Run the full unit + end-to-end test suite across all packages:

```bash
npm test
```

Or run each Phase Exit Gate individually:

```bash
# Phase 1 Gate: Hook shim safety contract, fail-open <100ms, malformed stdin handling
npx vitest run tests/e2e/phase1-hook-shim.test.ts

# Phase 2 Gate: Multi-language diff harvesting, secret redaction, drill generation, NO_DEFECT ratio, verification gate
npx vitest run tests/e2e/phase2-intelligence.test.ts

# Phase 3 Gate: Live daemon HTTP/WS lifecycle, SQLite & SM-2 updates, UI canvas hosting, MCP server tools
npx vitest run tests/e2e/phase3-daemon.test.ts tests/e2e/phase3-ui-mcp.test.ts

# Phase 4 Gate: Self-contained Antigravity plugin bundle, hooks.json guardrails, mcp_config.json, and auto-start verification
npx vitest run tests/e2e/phase4-plugin-bundle.test.ts
```
