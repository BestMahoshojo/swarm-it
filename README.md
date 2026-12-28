# Swarm it v2.2 🐝

**Peer-equal, leader-selectable, multi-project local Swarm bridging Google Antigravity (`agy acp` / Gemini) and OpenAI Codex (`codex app-server` / GPT) — without duplicating native agent memory or losing any official agent superpower.**

Zero runtime npm dependencies. Built on Node.js `node:sqlite`, `node:http` (REST + SSE + Streamable HTTP MCP), and both official persistent bidirectional JSON-RPC runtimes (`agy acp` v1 + `codex app-server` v2).

---

## Design Philosophy (v2.2)

- **Native Agent Assets Stay Native**: Codex keeps its official `~/.codex/memories/`, skills, plugins, configured MCPs, and OS sandbox; AGY keeps its official skills, plugins, rules, MCPs, `/browser`, and subagents. **Swarm it only maintains the shared team layer**: Shared Message Board, Shared Task Board, Shared Project Memory (`shared.md`), Roster, Worktrees, and Approvals.
- **Parallel Multi-Project Swarms + Opt-In Cross-Project Access**: Run multiple project Swarms concurrently with automatic port allocation (`4780+`), inspect all live projects via `swarmit ls`, create/switch/stop projects right from the Web UI or TUI, and explicitly authorize `ro` or `rw` cross-project access (`swarmit link <dir> --ro|--rw`).
- **Human-Friendly Web UI & tmux-Style Terminal Console**:
  - **Web Dashboard**: Instant **English / 中文** switcher, **System / Light / Dark** 3-mode theme toggle, and a **Projects** manager modal to switch, stop, or create & launch new parallel project Swarms.
  - **tmux-Style TUI (`swarmit attach` / `swarmit up -A`)**: Zero-dependency split-pane ANSI console with CJK alignment, live SSE updates, `Ctrl+B` prefix shortcuts (`?` help, `w` project switcher, `n`/`p`/`0-9` switch window, `c` create project, `t` cycle side pane, `a` approvals, `l` cycle leader, `o` open Web UI, `d` detach), slash commands, and `@member`/`/cmd` Tab autocomplete.
- **True Peer Equality & Hot-Swappable Leadership**: Run **Codex as Leader** (`-p codex`), **AGY as Leader** (`-p agy`), or **Leaderless Peer Swarm** (`-p peers`), and switch Leader anytime mid-project while retaining all native sessions.
- **Native Official Protocols + Streamable HTTP MCP (`/mcp/:token`)**: Both engines call the exact same first-class MCP tools directly — even inside Codex's strict `read-only` / `workspace-write` sandboxes.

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
npm link    # installs `swarmit` and `swarm-it` globally

# Launch & attach right into the tmux-style terminal console (Ctrl+B d detaches cleanly!)
swarmit up -A

# Or launch in background & open the Web Dashboard (EN/中文 · Light/Dark/System)
swarmit up -d -o

# Run a second project in parallel (auto-picks next free port)
swarmit new ../frontend -p peers -d -o

# Re-attach to any running Swarm from anywhere
swarmit attach frontend    # short alias: swarmit a frontend

# Explicitly authorize backend Swarm to read/write frontend (or read-only with --ro)
swarmit -P backend link ../frontend --rw

# See all parallel running Swarms & quick help
swarmit ls
swarmit -help
```

---

## Everyday CLI Cheat Sheet

```bash
# tmux-style interactive console & multi-project lifecycle (add `-P <name|dir>` on any command)
swarmit up [dir] [-p codex|agy|peers|empty] [-l <name|none>] [-a safe|ask|all] [--allow <dir>[:ro|:rw]] [-d|-A|-o]
swarmit new [dir] ...                              # alias for `swarmit up`
swarmit attach [project]                           # attach tmux-style TUI (aliases: a, tui, ui, sw)
swarmit ls                                         # list all parallel running Swarm projects
swarmit down [project|all]                         # stop current, named, or all Hubs (alias: kill)
swarmit open [project]                             # open Web Dashboard
swarmit -help | swarmit attach -help               # overview or per-command help
swarmit doctor                                     # check node, agy, codex, git & disk usage

# Fast daily collaboration
swarmit say "Build the auth endpoint and verify"   # posts to board (auto-routes to active Leader)
swarmit say "@gemini-dev @codex-dev sync schema"   # wake specific peers
swarmit lead codex-lead | agy-lead | none          # hot-switch Leader (keeps sessions)
swarmit mem                                        # read Shared Project Memory
swarmit mem "API uses JWT RS256"                   # append to Shared Project Memory

# Shared Task Board
swarmit tasks                                      # list tasks
swarmit task add "Implement OAuth callback"        # create task
swarmit task claim 1                               # atomic claim
swarmit task done 1 "All 12 tests pass"            # mark done

# Roster, Native Fork, Mid-Turn Steer, Hot Model Switch
swarmit spawn tester codex "Write fuzz tests" -w   # spawn new member in isolated worktree
swarmit fork codex-lead codex-perf "Profile CPU" -w
swarmit steer gemini-dev "Keep existing API signature"
swarmit model gemini-dev gemini-4-neon-xhigh xhigh

# Opt-in Cross-Project Access
swarmit link ../shared-lib --ro                    # grant read-only access
swarmit link ../frontend --rw                      # grant read-write access (files + live Swarm MCP)
swarmit links                                      # list authorized links
swarmit unlink frontend                            # revoke access immediately

# Worktrees
swarmit diff gemini-dev                            # inspect isolated worktree diff
swarmit merge gemini-dev                           # merge worktree branch into main
swarmit prune                                      # remove clean inactive worktrees
```

---

## MCP Tools Exposed to Both AGY & Codex (`/mcp/:token`)

| Category | Tools |
| --- | --- |
| **Shared Board** | `board_read`, `board_post` |
| **Shared Project Memory** | `memory_read`, `memory_write` |
| **Shared Task Board** | `task_list`, `task_create`, `task_claim`, `task_update` |
| **Roster & Native Fork** | `member_list`, `member_add`, `member_fork` |
| **Authorized Cross-Project** | `project_list`, `project_read`, `project_write` |

## Tests

```bash
npm test
```

## License

MIT
