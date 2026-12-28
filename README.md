# Swarm it v2.5 🐝

**Peer-equal, leader-selectable, multi-project local Swarm bridging Google Antigravity (`agy acp` / Gemini) and OpenAI Codex (`codex app-server` / GPT) — without duplicating native agent memory or losing any official agent superpower.**

Zero runtime npm dependencies. Built on Node.js `node:sqlite`, `node:http` (REST + SSE + Streamable HTTP MCP), and both official persistent bidirectional JSON-RPC runtimes (`agy acp` v1 + `codex app-server` v2).

---

## Design Philosophy (v2.5)

- **Native Agent Assets Stay Native**: Codex keeps its official `~/.codex/memories/`, skills, plugins, configured MCPs, and OS sandbox; AGY keeps its official skills, plugins, rules, MCPs, `/browser`, and subagents. **Swarm it only maintains the shared team layer**: Shared Message Board, Shared Task Board, Shared Project Memory (`shared.md`), Roster, Worktrees, and Approvals.
- **Leaderless Peer Mode by Default · Imported Projects Keep Original AI as Leader**: Fresh Swarms default to **Peer Mode (`peers`, no Leader)** so Gemini & Codex collaborate as equals. Projects imported from **Codex (`~/.codex`)** or **Antigravity (`~/.gemini/antigravity`)** via `swarmit import` or the Web UI automatically assign the original AI as default Leader and attach its native session ID.
- **Dynamic Team Self-Organization & Tunable Limits**: Humans *and* AIs (via `member_add`, `member_fork`, `member_update`, `member_remove`, `leader_set`) can rename AI handles, switch role identities/briefs/models, or retire teammates. Auto-turn limits, max team size, per-turn timeout, and project goals are live-tunable in Web UI (`⚙`), CLI (`swarmit set`), and TUI (`/config`).
- **True Multi-Pane Tiling (Terminal + Web) + Bilingual & 3-Mode Theme**:
  - **tmux-Style Terminal TUI (`swarmit attach --split` / `Ctrl+B %` / `"`)**: Tile up to 4 live Swarm Hubs side-by-side, top-bottom, or in a 2×2 grid inside one terminal with CJK alignment, `Ctrl+B z` zoom, `Ctrl+B x` close pane, `Ctrl+B w/i` switch/import, and `Ctrl+B d` detach.
  - **Calm Studio Web Workspace & VS Code-Style Welcome Home (v2.5)**: Minimal 44px monochrome header, borderless AGY/Codex-inspired sidebars with **drag-to-collapse** (drag all the way to edge to hide; drag back out from the screen edge or click the sidebar icon to restore pre-drag width), floating rounded composer card, segmented inspector rail, **drag-to-close split panes** (2-Col / 2-Row / 2×2 Grid), instant **English / 中文** switcher, **System / Light / Dark** theme toggle, and clean VS Code-inspired Welcome Launcher.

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

# Open the VS Code-style Welcome Home (pick/create/import/split projects — never pollutes cwd!)
swarmit up

# Or open a specific project directory directly in background + Web UI (blank by default, no leader)
swarmit up .                     # or: swarmit up ~/code/my-app -p peers

# Or launch & attach right into the tmux-style terminal console (Ctrl+B d detaches cleanly!)
swarmit up . -A

# Run a second project in parallel (auto-picks next free port)
swarmit new ../frontend

# Re-attach to any running Swarm from anywhere (or --split to tile all running Swarms!)
swarmit attach frontend    # short alias: swarmit a frontend
swarmit attach --split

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
| **Roster & Self-Management** | `member_list`, `member_add`, `member_fork`, `member_update`, `member_remove`, `leader_set` |
| **Authorized Cross-Project** | `project_list`, `project_read`, `project_write` |

## Tests

```bash
npm test
```

## License

MIT
