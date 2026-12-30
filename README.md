<p align="center">
  <img src="assets/logo.svg" width="72" height="72" alt="Swarm it" />
</p>

<h1 align="center">Swarm it</h1>

<p align="center">
  <strong>A local multi-agent workspace where Google Antigravity (Gemini) and OpenAI Codex (GPT) collaborate as equals on real projects — without giving up their native capabilities.</strong>
</p>

<p align="center">
  Zero runtime dependencies · Built on Node.js <code>node:sqlite</code>, <code>node:http</code>, <code>agy acp</code> &amp; <code>codex app-server</code>
</p>

---

## Why Swarm it?

Modern coding agents are remarkably strong in different ways—Gemini (Antigravity) excels at broad architectural synthesis, multimodal context, and rapid exploration, while GPT (Codex) excels at surgical implementation, deep debugging, and rigorous verification. Yet in daily workflows, each agent still lives in its own isolated chat window and spawns subagents only inside its own ecosystem.

**Swarm it** brings both runtimes into a single shared project workspace so they can read each other's messages, claim shared tasks, share project conclusions, review each other's diffs, and organize teammates dynamically—all while running on their official persistent runtimes.

---

## What You Can Do With It

- **Cross-Model Engineering Teams**: Pair Gemini and Codex inside the same repository—e.g. one designs and audits while the other implements and stress-tests—either as **leaderless peers** or with **any member hot-switched as Leader**.
- **Blind Independent Rounds & Scoped Visibility**: Toggle **Blind Independent Answer** so Gemini and Codex form independent conclusions without anchoring on each other—drafts stay isolated until everyone submits, then auto-reveal with a 1-click cross-critique round. Both humans and AIs can scope messages to Public, Specific Members, Hide-From, DM, or Human-Only.
- **Worktree Delivery Cards & Verification Gate**: When adding a second writer in a Git repo, Swarm it defaults to an isolated worktree. Completed worktree turns automatically attach an inline **Delivery Card** showing branch, changed files, and `+/-` stats, with 1-click **Diff**, **Run Verify** (project-level deterministic check command), **Cross-Engine Review**, and **Merge**.
- **Continue Existing Codex & Antigravity Projects**: Discover local projects from `~/.codex` and `~/.gemini/antigravity` and import them in one click. Imported projects automatically set the original AI as default Leader and attach its native session.
- **Run Multiple Projects in Parallel**: Spin up independent Swarm Hubs for backend, frontend, and shared libraries simultaneously, tile up to 4 live projects side-by-side in the **Web Split Workspace** or **tmux-style Terminal TUI**, and grant explicit **read-only (`--ro`)** or **read-write (`--rw`)** cross-project access only when needed.
- **Real-Time Streaming & Multimodal File Input**: Watch both agents stream responses and tool activity live on the shared board, and attach screenshots, images, audio, or project files via file picker, paste (`Cmd+V`), drag-and-drop, or CLI (`--file`) — delivered natively to AGY ACP and Codex App Server.
- **Native Approvals & Context Compaction (`/compact`)**: Defer approvals, sandboxing, and long-context management directly to each agent's official configuration, and trigger native compaction anytime via `/compact` in Web, TUI, or CLI (`swarmit compact`).
- **Steer and Fork Live**: Guide a running turn mid-flight without aborting, fork an agent's live session natively to explore an alternative approach, and hot-swap models while preserving context.
- **Dynamic Team Self-Organization**: Both humans and AIs (via MCP) can spawn teammates, rename handles, switch role identities (including an optional read-only collaboration advisor), adjust auto-turn limits/timeouts, or retire completed roles.

---

## Design Philosophy

### 1. Shared Team Layer Only — Native Assets & Policies Stay Native
Swarm it intentionally avoids reinventing or overriding each agent's ecosystem.
- **Codex** continues using its official `~/.codex/config.toml` approval/sandbox settings, `~/.codex/memories/`, skills, plugins, configured MCP servers, and native context compaction (`thread/compact/start`).
- **Antigravity (AGY)** continues using its official permission settings, skills, plugins, rules, MCP servers, browser, subagents, and native `/compact`.
- **Swarm it** maintains *only* the shared collaboration layer: **Shared Message Board (with live streaming & attachments)**, **Shared Task Board**, **Shared Project Memory (`shared.md`)**, **Roster**, **Git Worktrees**, and a transparent pass-through inbox whenever a native agent asks for input or approval.

### 2. Peer-Equal by Default, Flexible Hierarchy on Demand
Fresh projects start blank—no forced leader, no unsolicited roles, and no `.swarm-it/` files dropped into your directory until you explicitly open or create a project. Start with a Peer Swarm, designate Codex or Gemini as Leader, or switch mid-project without resetting any agent's warm session.

### 3. Official Persistent Protocols, Zero Dependency Overhead
Instead of wrapping one-shot CLI calls or re-implementing model runners, Swarm it speaks directly to both official persistent JSON-RPC servers (`agy acp` and `codex app-server`) and exposes a standard **Streamable HTTP MCP** endpoint (`/mcp/:token`). The entire orchestrator runs on built-in Node.js modules with zero runtime npm dependencies.

### 4. Calm, Quiet Interface
The workspace stays out of your way—borderless sidebars that drag all the way to the edge to hide, split panes that drag to resize or close, instant English/中文 switching, System/Light/Dark themes, and a minimal Welcome launcher for jumping across projects.

---

## Requirements

- **Node.js >= 22.5** (built-in `node:sqlite`)
- **Google Antigravity CLI (`agy`)** signed in (`agy login`)
- **OpenAI Codex CLI (`codex`)** signed in (`codex login`)
- **Git** (optional; required for `worktree` isolation)

---

## Quick Start

```bash
git clone https://github.com/BestMahoshojo/swarm-it.git
cd swarm-it
npm link    # installs `swarmit` and `swarm-it` globally
```

```bash
# Launch the Welcome Home (open, create, import, or split projects without touching cwd)
swarmit up

# Open a specific project directory in background + Web UI
swarmit up .                        # blank start (pick roles inside)
swarmit up ~/code/my-app -p peers   # start with Gemini + Codex peer swarm

# Launch and attach directly to the tmux-style terminal console (Ctrl+B d detaches)
swarmit up . -A

# Import an existing Codex or Antigravity project (original AI becomes default Leader)
swarmit import

# Run multiple projects in parallel and tile them in terminal or Web split view
swarmit new ../frontend
swarmit attach --split
```

---

## Everyday CLI Reference

Add `-P <name|dir>` to target any running project from anywhere. Run `swarmit -help` or `swarmit <cmd> -help` for details.

```bash
# Lifecycle & Navigation
swarmit up [dir] [-p empty|peers|codex|agy] [-l <name|none>] [-a safe|ask|all] [-d|-A|-o]
swarmit attach [project] [--split]                 # tmux-style TUI (aliases: a, tui, ui, sw)
swarmit ls                                         # list all running Swarm projects
swarmit open [project]                             # open Web workspace in browser
swarmit restart [project|home|all] [--open]        # restart running Hubs or Welcome Home in place
swarmit down [project|all]                         # stop one or all running Hubs
swarmit doctor                                     # verify Node, agy, codex, git & storage

# Collaboration & Control
swarmit say "Audit auth middleware and add tests"  # post to board (routes to Leader if set)
swarmit say "Fix layout bug" --file ./bug.png      # attach image or file natively
swarmit say "@gemini-dev @codex-dev sync schema"   # wake specific members
swarmit compact [member]                           # run native /compact on AGY & Codex
swarmit lead <member|none>                         # hot-switch Leader or Peer Mode
swarmit mem [note]                                 # read or append Shared Project Memory
swarmit tasks | task add|claim|done                # manage Shared Task Board
swarmit set --max-turns 20 --timeout 900           # tune Swarm limits live

# Members, Worktrees & Cross-Project Access
swarmit spawn <name> <agy|codex> "<brief>" [-w]    # add teammate (-w = isolated git worktree)
swarmit fork <src> <dst> "<brief>" [-w]            # native session/thread fork
swarmit steer <name> "<guidance>"                  # mid-turn steering without abort
swarmit model <name> <model-id> [effort]           # hot-switch model keeping session
swarmit link <other-dir> --ro | --rw               # authorize cross-project access
swarmit diff|merge|prune [member]                  # inspect, merge, or clean up worktrees
```

---

## MCP Tools Exposed to Agents (`/mcp/:token`)

| Category | Tools |
| --- | --- |
| **Shared Board** | `board_read`, `board_post` |
| **Shared Memory** | `memory_read`, `memory_write` |
| **Task Board** | `task_list`, `task_create`, `task_claim`, `task_update` |
| **Team & Roles** | `member_list`, `member_add`, `member_fork`, `member_update`, `member_remove`, `leader_set` |
| **Cross-Project** | `project_list`, `project_read`, `project_write` |

---

## Development

```bash
npm test
```

## License

MIT
