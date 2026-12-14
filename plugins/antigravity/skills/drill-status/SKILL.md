---
name: drill-status
description: >-
  Inspect your private CodeDrill Comprehension Debt Map, active drill streak,
  and open the next pending interactive micro-drill in the CodeDrill canvas.
  Triggered by the /drill-status slash command.
---

# CodeDrill Status (`/drill-status`)

Use this skill when the user invokes `/drill-status` or asks about their
codebase comprehension debt, pending micro-drills, or active mastery streak.

## Procedure

1. Call the `get_comprehension_debt_summary` MCP tool (passing the current
   workspace root as `workspace` if known) to fetch:
   - Overall Comprehension Debt score (`0–100`, lower is better)
   - Overall accuracy / mastery percentage and active streak
   - Count of high-risk unreviewed files and pending drills
   - Per-file risk & mastery breakdown
2. Present a concise, scannable summary table of the highest-risk unreviewed
   directories and files.
3. If there are pending drills (or if the user asked to practice), call
   `get_pending_drill` so the interactive CodeDrill MCP App canvas opens in the
   side pane (`ui://codedrill/canvas`).
4. If the local CodeDrill daemon is unreachable (`daemonOnline: false`), let
   the user know they can start it with `codedrill-daemon` (default
   `http://127.0.0.1:48210`) or still explore the interactive demo canvas.
