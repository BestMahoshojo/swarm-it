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

- **Executive Project Council, Ordered Floor & Cold-Lurk Folding**: Bring Gemini (Antigravity) and Codex (GPT) leaders into one calm project council. Multi-member discussions run **one speaker at a time in order** with `board_pass` silent skipping; when a silent member wakes up later, earlier long unmentioned Hall posts outside the recent window are folded into 1-line pullable `board_read` summaries so public discussion stays transparent without polluting context windows. Heavy coding/exploration stays inside each agent's own native subagents and tools.
- **Multi-Channel Workspace (Council Hall · 1v1 DM · Quest Rooms)**: Keep the main **Council Hall** focused on top-level decisions, switch any member card into a dedicated **1v1 DM** channel (kept out of the Hall), and open any Quest's **Discuss** room so Quest-specific back-and-forth stays strictly scoped to that Quest's participants.
- **RPG-Style Quest Board (Issuer · Assignees · Reviewers)**: Post Quests with explicit **Issuer**, **Assignees** (multi-model), **Reviewers** (cross-engine peers and/or human), and acceptance criteria. Assignees run the project verification gate automatically on `task_submit`, reviewers sign off or reject via `task_review` (looping fixes back automatically with a 2-round circuit breaker that escalates deadlocks to council), and only final consensus surfaces to the council board.
- **Blind Independent Rounds (1-Click Toggle)**: Toggle **Blind** directly from the Council Hall composer so Gemini and Codex form independent conclusions concurrently without anchoring on each other—drafts stay isolated until everyone submits, then auto-reveal with a 1-click cross-critique round.
- **Project Charter (`SWARM.md`) & Concise Built-In Discipline**: Like `AGENTS.md`, maintain an optional project-level `SWARM.md` (or `.swarm-it/SWARM.md`, editable directly in the Shared tab) for your project's own architecture, coding, Git, and collaboration rules—hot-injected into both Codex and Gemini on save alongside Swarm it's concise 6-rule collaboration & Git discipline.
- **Multi-Model Parallel Git Worktrees & Delivery Cards**: New Git projects auto-initialize with an initial commit so preset teams and additional writable teammates spawn straight into isolated `git worktree` branches automatically—no manual confirmation popups. Completed worktree turns automatically attach an inline **Delivery Card** showing branch, linked Quest, changed files, and `+/-` stats, with 1-click **Diff**, **Run Verify**, **Cross-Engine Review**, and **Merge** (auto-completing linked Quests).
- **Clean 3-Tab Workspace & On-Demand Diff Modal**: Keep system events out of the council chat inside a dedicated **Notices** tab (`Quests · Shared · Notices`), inspect worktree diffs on demand from Delivery Cards or member cards, toggle **Cross-Project Access (`Off / RO / RW`)** right inside Settings, and open projects instantaneously with the built-in Finder-style folder browser (plus 1-click native OS Finder fallback).
- **In-Place Context Rollover & Native Compaction (`/compact`)**: Defer approvals, sandboxing, and long-context compaction directly to each agent's official runtime; when a long session degrades, roll over **in-place** (`换新会话` / `/rollover` / `member_rollover`) to archive the old session history while preserving the exact member handle, role, Leader status, and worktree.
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
| **Shared Board** | `board_read`, `board_post` (incl. `task_id` Quest rooms), `board_pass` |
| **Shared Memory** | `memory_read`, `memory_write` |
| **Quest Board** | `task_list`, `task_create`, `task_claim`, `task_submit`, `task_review`, `task_update` |
| **Team & Roles** | `member_list`, `member_add`, `member_fork`, `member_rollover`, `member_update`, `member_remove`, `leader_set` |
| **Cross-Project** | `project_list`, `project_read`, `project_write` |

---

## Development

```bash
npm test
```

## License

MIT
