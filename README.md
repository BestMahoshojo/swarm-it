# Swarm it v2 🐝

**Peer-equal, leader-selectable, local-first single-project Swarm bridging Google Antigravity (`agy acp` / Gemini) and OpenAI Codex (`codex app-server` / GPT) — without losing either agent's native superpowers.**

Zero runtime npm dependencies. Uses Node.js built-in `node:sqlite`, `node:http` (REST + SSE + Streamable HTTP MCP), and both official persistent bidirectional JSON-RPC runtimes (`agy acp` v1 + `codex app-server` v2).

---

## What's New in v2

- **True Persistent Official Protocols (Zero Capability Loss)**:
  - **AGY (`agy acp --stdio`)**: Warm persistent sessions, native `session/fork`, hot `session/set_model` & `session/set_mode`, native per-session HTTP MCP (`mcpCapabilities.http`), `_meta.antigravity.systemPrompt.append`, live `session/request_permission` callbacks, and full preservation of all existing AGY skills, plugins, MCPs, `/browser`, and subagents.
  - **Codex (`codex app-server` v2)**: Warm persistent threads, native `thread/fork`, native mid-turn `turn/steer` & `turn/interrupt`, per-thread HTTP MCP injection (`config.mcp_servers.swarm_it`) working even inside strict `read-only` / `workspace-write` sandboxes, live approval forwarding (`commandExecution`, `fileChange`, `permissions`, `requestUserInput`), Codex global memory isolation (`features.memories = false`), and full preservation of all pre-existing Codex skills, plugins, and MCP servers.
- **Peer-Equal & User-Selectable Leadership**:
  - Pick **Codex as Leader** (`--preset codex-lead`), **AGY as Leader** (`--preset agy-lead`), or **Leaderless Peer Swarm** (`--preset peers`) — and hot-switch `leaderMemberId` anytime mid-project while retaining all native sessions.
- **Native Streamable HTTP MCP Bus (`/mcp/:token`)**:
  - Both engines call the exact same 11 first-class MCP tools (`board_read`, `board_post`, `memory_read`, `memory_write`, `member_list`, `member_add`, `member_fork`, `task_list`, `task_create`, `task_claim`, `task_update`) directly with server-enforced per-member identity — no shell-CLI hacks or global config mutation.
- **Shared Task Board + Atomic Claims**:
  - Inspired by Claude Code Agent Teams: peers atomically claim pending tasks (`task_claim`) with dependency checks so no two agents duplicate work.
- **Interactive Approvals, Mid-Turn Steer, Native Fork, Hot Model Switch**:
  - Approve/decline sensitive agent commands and answer agent questions directly in the Web UI; nudge active agents mid-turn without killing them; fork any member's conversation context natively; swap models on quota exhaustion without losing conversation state.

---

## Requirements

- **Node.js >= 22.5** (built-in `node:sqlite`)
- **Google Antigravity CLI (`agy`)** authenticated (`agy login`)
- **OpenAI Codex CLI (`codex`)** authenticated (`codex login`)
- **Git** (optional; required for isolated `worktree` mode)

---

## Quick Start

```bash
git clone https://github.com/BestMahoshojo/swarm-it.git
cd swarm-it

# Start with Codex leading Gemini + Codex builders (default)
node bin/swarm-it start --project /path/to/your/repo --preset codex-lead --open

# Or AGY leading Gemini + Codex
node bin/swarm-it start --project /path/to/your/repo --preset agy-lead --open

# Or Leaderless Peer Swarm (atomic Task Board + direct @mentions)
node bin/swarm-it start --project /path/to/your/repo --preset peers --open

# Optional: link `swarm-it` globally
npm link
```

### Built-in Presets

| Preset | Leader | Members | Best For |
| --- | --- | --- | --- |
| `codex-lead` *(default)* | `@codex-lead` (`codex`) | `@codex-lead`, `@gemini-dev` (`agy`, worktree), `@codex-dev` (`codex`, worktree) | GPT/Codex orchestrating parallel Gemini + Codex work |
| `agy-lead` / `duo` | `@agy-lead` (`agy`) | `@agy-lead`, `@gemini-dev` (`agy`, worktree), `@codex-rev` (`codex`, readonly) | Gemini leading + independent Codex review/verification |
| `peers` | `null` (Leaderless) | `@gemini-dev` (`agy`, worktree), `@codex-dev` (`codex`, worktree) | Equal peers self-coordinating via atomic `task_claim` |
| `empty` | `null` | None | Custom roster |

---

## CLI Reference

```bash
# Hub lifecycle
swarm-it start [--project <dir>] [--port <n>] [--preset codex-lead|agy-lead|peers|empty]
               [--leader <name|none>] [--goal "<goal>"]
               [--approval-mode auto-safe|ask-human|auto-all]
               [--runtime persistent|batch] [--max-hops <n>] [--max-members <n>] [--open]
swarm-it status [--json]
swarm-it stop
swarm-it leader [<member-name> | none]

# Board & Shared Tasks
swarm-it board read [--since <id>] [--json]
swarm-it board post [--to @a,@b] ("message" | --stdin)
swarm-it task list [--status pending|in_progress|done|blocked]
swarm-it task create --title "<title>" [--owner <name>]
swarm-it task claim <task-id>
swarm-it task update <task-id> --status <status> [--result "<text>"]

# Dual-Layer Local Memory
swarm-it mem read --shared | --private [--member <name>]
swarm-it mem write --shared | --private [--append|--replace] [--rev <n>] ("<text>" | --stdin)

# Roster, Native Fork, Hot Model Switch, Mid-Turn Steer
swarm-it member list [--all]
swarm-it member add --name <slug> --engine <agy|codex> [--workspace inherit|worktree] [--readonly] --brief "..." [--wake]
swarm-it member fork <source> --name <new> [--workspace inherit|worktree] [--brief "..."] [--wake]
swarm-it member model <name> --model <id> [--effort <lvl>]
swarm-it member steer <name> "<mid-turn guidance>"
swarm-it member (pause|resume|wake|abort|kill) <name> [--remove-worktree]

# Approvals & Worktrees
swarm-it approval list [--pending]
swarm-it approval resolve <id> --decision <accept|acceptForSession|decline|cancel>
swarm-it worktree diff <name>
swarm-it worktree merge <name>

# Standalone stdio MCP bridge
swarm-it mcp
```

---

## Architecture (Two-Layer Protocol Stack)

```text
                ┌──────────────────────────────────────────┐
                │   Swarm it Hub (SQLite + SSE + Web UI)   │
                │  Board · Tasks · Shared/Private Memory   │
                │   Approvals · Worktrees · Leader State   │
                └──────┬────────────────────────────┬──────┘
      Layer 1:         │ JSON-RPC (stdio)           │ JSON-RPC (stdio)
      Runtime Control  ▼                            ▼
            ┌─────────────────────┐      ┌────────────────────────┐
            │  agy acp (ACP v1)   │      │ codex app-server (v2)  │
            │  Skills/Plugins/MCP │      │ Skills/Plugins/MCP     │
            │  /browser · fork    │      │ Sandbox · steer · fork │
            └──────────┬──────────┘      └───────────┬────────────┘
      Layer 2:         │ Streamable HTTP MCP         │ Streamable HTTP MCP
      Swarm Bus        └──────────► /mcp/:token ◄────┘
```

All state stays cleanly inside `<project>/.swarm-it/` (automatically excluded via `.git/info/exclude`).

## Tests

```bash
npm test
```

## License

MIT
