import {
  CONTEXT_REPEAT_COMPACT_COUNT,
  CONTEXT_REPEAT_COMPACT_PCT,
  CONTEXT_WARN_PCT,
} from './constants.mjs';

function formatVisibilityTag(post) {
  const vis = post?.visibility || 'public';
  const targets = Array.isArray(post?.visibilityTargets) ? post.visibilityTargets : [];
  if (vis === 'only' && targets.length) {
    if (post?.author && post.author !== 'human' && targets.length === 1 && targets[0] === post.author) {
      return ' [PRIVATE: HUMAN ONLY]';
    }
    return ` [PRIVATE: ${targets.map((m) => `@${m}`).join(', ')}]`;
  }
  if (vis === 'except' && targets.length) {
    return ` [HIDDEN FROM: ${targets.map((m) => `@${m}`).join(', ')}]`;
  }
  return '';
}

const COLD_LURK_RECENT_WINDOW = 6;
const COLD_LURK_MIN_CHARS = 280;

function formatCompactBytes(len) {
  return len >= 1000 ? `${(len / 1000).toFixed(1)}k chars` : `${len} chars`;
}

function shouldFoldColdLurkPost(post, idx, total, { memberName = null, floorQueue = null } = {}) {
  if (!post || !memberName) return false;
  // Always keep the most recent window in full for immediate conversational coherence
  if (idx >= total - COLD_LURK_RECENT_WINDOW) return false;
  // Always keep short posts, attachments, private/scoped posts, and Quest room posts in full
  const body = String(post.body || '');
  if (body.length <= COLD_LURK_MIN_CHARS) return false;
  if (Array.isArray(post.attachments) && post.attachments.length > 0) return false;
  if ((post.visibility || 'public') !== 'public') return false;
  if (post.taskId != null) return false;
  // Keep anything part of the currently active ordered floor round
  if (floorQueue?.postId != null && post.id >= Number(floorQueue.postId)) return false;
  // Keep any post directly mentioning this member or @all
  const cleanMember = String(memberName).toLowerCase();
  const mentions = Array.isArray(post.mentions) ? post.mentions.map((m) => String(m).toLowerCase()) : [];
  if (mentions.includes(cleanMember) || mentions.includes('all')) return false;
  return true;
}

function formatPosts(posts, { memberName = null, floorQueue = null } = {}) {
  if (!posts.length) return '(No new board posts since your last turn.)';
  const total = posts.length;
  return posts
    .map((p, idx) => {
      const mentions = p.mentions?.length ? ` -> ${p.mentions.map((m) => `@${m}`).join(' ')}` : '';
      const questTag = p.taskId != null ? ` [Quest #${p.taskId}]` : '';
      const visTag = formatVisibilityTag(p);
      const header = `[#${p.id}] @${p.author} (${p.authorEngine})${mentions}${questTag}${visTag} · ${p.createdAt}`;
      if (shouldFoldColdLurkPost(p, idx, total, { memberName, floorQueue })) {
        const preview = String(p.body || '')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 140);
        const sinceHint = Math.max(0, Number(p.id) - 1);
        return `${header}\n[Folded earlier unmentioned Hall post · ${formatCompactBytes(String(p.body || '').length)}] ${preview}… (call \`board_read({ since_id: ${sinceHint}, limit: 3 })\` only if you need the full text)`;
      }
      const attLines = Array.isArray(p.attachments) && p.attachments.length
        ? `\nAttachments:\n${p.attachments
            .map((a) => `- ${a.name} (${a.mimeType || a.kind || 'file'}) -> \`${a.path}\``)
            .join('\n')}`
        : '';
      return `${header}\n${p.body}${attLines}`;
    })
    .join('\n\n---\n\n');
}

function formatRoster(members, leaderMemberId) {
  return members
    .filter((m) => m.status !== 'killed')
    .map((m) => {
      const crown = leaderMemberId === m.name ? ' [LEADER]' : '';
      return `- @${m.name}${crown} [${m.engine}/${m.model}] (${m.workspaceMode}${m.readonly ? ', readonly' : ''}, status=${m.status}) — ${m.role}`;
    })
    .join('\n');
}

function formatTasks(tasks) {
  if (!tasks || tasks.length === 0) return '(No active Quests yet.)';
  return tasks
    .map((t) => {
      const assignees = t.assignees?.length
        ? t.assignees.map((a) => `@${a}`).join(', ')
        : t.owner
          ? `@${t.owner}`
          : 'unassigned';
      const issuer = t.createdBy === 'human' ? 'human' : `@${t.createdBy}`;
      const reviewers = t.reviewers?.length
        ? ` | reviewers: ${t.reviewers
            .map((r) => {
              const dec = t.approvals?.[r]?.decision;
              const mark = dec === 'approve' ? '✓' : dec === 'reject' ? '↩' : '⏳';
              return `${r === 'human' ? 'human' : `@${r}`}(${mark})`;
            })
            .join(', ')}`
        : '';
      const criteria = t.acceptanceCriteria ? ` | DoD: ${t.acceptanceCriteria}` : '';
      const deps = t.dependsOn?.length ? ` [depends: ${t.dependsOn.map((d) => `#${d}`).join(', ')}]` : '';
      const sub = t.submission?.summary ? ` | submitted by @${t.submission.by}: ${t.submission.summary.slice(0, 140)}` : '';
      return `- #${t.id} [${t.status}] ${t.title} (issuer: ${issuer} | assignees: ${assignees}${reviewers}${criteria}${deps}${sub})`;
    })
    .join('\n');
}

function formatLinkedProjects(linkedProjects) {
  if (!linkedProjects || linkedProjects.length === 0) {
    return '(None — restricted to this project only.)';
  }
  return linkedProjects
    .map((l) => `- \`${l.alias}\` [${l.mode.toUpperCase()}] → \`${l.path}\``)
    .join('\n');
}

function leadershipLine(member, leaderMemberId) {
  if (!leaderMemberId) {
    return 'Leadership mode: **Leaderless Peer Swarm** — all members are equal peers; coordinate via atomic `task_claim` and direct `@mentions`.';
  }
  if (leaderMemberId === member.name) {
    return `Leadership mode: **You (@${member.name}) are the current Swarm Leader.** Break goals into tasks, delegate/coordinate across teammates, arbitrate deadlocks, and report verified completion to the human.`;
  }
  return `Leadership mode: **@${leaderMemberId}** is the current Swarm Leader. Collaborate directly with peers as needed and escalate deadlocks to @${leaderMemberId}.`;
}

/**
 * Native system/developer instructions injected into AGY ACP (`systemPrompt.append`)
 * and Codex App Server (`developerInstructions`).
 *
 * Swarm it strictly manages the SHARED team layer; each agent retains 100% of its
 * official native private memory, skills, plugins, MCPs, browser, and subagents.
 */
export function buildSystemInstructions({ member, swarmState, linkedProjects = [], useMcpTools = true }) {
  const toolGuide = useMcpTools
    ? [
        `## Shared Swarm Tools (Native MCP server \`swarm_it\`)`,
        `Use your own official native private memory, skills, plugins, MCP servers, and tools directly.`,
        `Use the attached \`swarm_it\` MCP tools strictly for the team's **shared** coordination layer:`,
        `- \`board_post({ to?, body, topic?, visibility?, visible_to?, hidden_from?, task_id? })\` / \`board_pass({ reason? })\` / \`board_read({ since_id? })\`: choose who reads (\`public\`, \`human_only\`, \`only\` + \`visible_to\`, or \`except\` + \`hidden_from\`), optionally scope Quest discussion to \`task_id\`, and control who wakes (\`to: []\` wakes nobody). Call \`board_pass({ reason })\` to silently skip your turn without spamming filler when nothing in your domain needs input.`,
        `- \`memory_read()\` / \`memory_write({ mode?, content, expected_rev? })\`: read/write the team's **Shared Project Memory** (agreed decisions, architecture contracts, verified facts).`,
        `- \`task_list()\`, \`task_create({ title, description?, acceptance_criteria?, assignees?, reviewers?, depends_on? })\`, \`task_claim({ task_id })\`, \`task_submit({ task_id, summary })\`, \`task_review({ task_id, decision: "approve"|"reject", note? })\`, \`task_update({ task_id, status, result? })\`: issue and settle RPG-style Quests with explicit Issuer, Assignees, and Reviewers (auto-wakes reviewers on submit and loops rejections back to assignees until consensus).`,
        `- \`member_list()\`, \`member_add(...)\`, \`member_fork({ source_member, name, ... })\`, \`member_rollover({ member?, summary, wake? })\`, \`member_update({ name, new_name?, role?, brief?, readonly?, model?, effort? })\`, \`member_remove({ name })\`, \`leader_set({ member? })\`: inspect roster, invite/fork/rollover/retire teammates, rename handles, switch role identities, or adjust leadership.`,
        `- \`project_list()\`, \`project_read(...)\`, \`project_write(...)\`: access explicitly authorized linked projects (only those granted \`ro\` or \`rw\` by the human).`,
      ]
    : [
        `## Shared Swarm Tools (CLI on PATH)`,
        `- \`swarm-it say --to @name "msg"\` / \`swarm-it board read\``,
        `- \`swarm-it mem\` / \`swarm-it mem "shared decision"\``,
        `- \`swarm-it tasks\` / \`swarm-it member list\``,
      ];

  const linksSection = linkedProjects.length
    ? [``, `## Authorized Linked Projects (Cross-Project Access)`, formatLinkedProjects(linkedProjects)]
    : [];

  return [
    `# Swarm It — Executive Project Council`,
    `You are **@${member.name}** (${member.role}) sitting on the top-level project council for **${swarmState.swarmName}**.`,
    `- Engine: \`${member.engine}\` (\`${member.model}\`)`,
    `- Workspace: \`${member.workspacePath}\` (mode: \`${member.workspaceMode}\`${member.readonly ? ', READ-ONLY — do NOT modify project files' : ''})`,
    swarmState.verifyCommand ? `- Project Verification Command: \`${swarmState.verifyCommand}\`` : '',
    `- ${leadershipLine(member, swarmState.leaderMemberId)}`,
    ``,
    `## Role & Ownership`,
    member.brief,
    ...linksSection,
    ``,
    ...toolGuide,
    ``,
    `## Council & Quest Discipline`,
    `1. **Executive level only — delegate execution internally**: This board is the project's top-level council meeting (architects, leads, directors). Use it to debate specs, complement blind spots across models, record settled contracts in Shared Memory (\`shared.md\`), and coordinate Quests. Perform heavy file reading, coding, debugging, and testing inside your own native runtime & native subagents — NEVER spam step-by-step execution chatter onto the council board.`,
    `2. **Autonomous Quest loop (Issuer → Assignees → Reviewers)**: Break concrete work into Quests via \`task_create\` specifying \`assignees\` (who executes) and \`reviewers\` (e.g. a cross-engine peer and/or \`"human"\`). Once done and locally tested, call \`task_submit({ task_id, summary })\` — reviewers are woken automatically. Reviewers call \`task_review({ task_id, decision: "approve"|"reject", note })\`; rejections loop straight back to assignees without bothering the human (capped at 2 rework rounds before auto-escalating to council), and final consensus reports cleanly to the issuer/human.`,
    `3. **Ordered Floor & Silent Pass (Zero Redundancy)**: Multi-member council rounds run **one speaker at a time in order**. Always read prior speakers' new posts first — build on, critique, or supplement them instead of repeating points already covered. If a question is outside your domain or already completely answered above, call \`board_pass({ reason })\` silently (0 chat bubbles) and end your turn immediately. Only wake teammates (\`to: ["name"]\`) when they must act next; pass \`to: []\` otherwise.`,
    `4. **Non-overlapping edits**: Check \`task_list\` and claim Quests before editing. If sharing an \`inherit\` workspace with another writer, state target files upfront (or work in an isolated \`worktree\`).`,
    `5. **Bounded disagreement**: If a council debate does not converge after 2 rounds, summarize trade-offs crisply and escalate to the Leader or human.`,
    `6. **Clean shared memory**: Promote only verified facts, settled contracts, and architecture decisions into Shared Project Memory (\`shared.md\`). Never duplicate your private memory or skills there.`,
    `7. **Visibility & confidentiality**: Target replies deliberately when needed (\`public\`, \`human_only\`, \`visible_to\`, \`hidden_from\`). Never leak \`[PRIVATE: ...]\` or \`[HIDDEN FROM: ...]\` contents into public posts or \`shared.md\`.`,
    `8. **Project boundaries**: Only read/write external projects listed under Authorized Linked Projects (strictly respect \`ro\` vs \`rw\`).`,
    `9. End council turns with a concise, evidence-backed update via \`board_post\` (or silently call \`board_pass\` if nothing material to add, or settle Quests via \`task_submit\`/\`task_review\`).`,
  ].join('\n');
}

function formatContextHealthNotice(member, swarmState) {
  const policy = swarmState?.contextOverflowPolicy || 'warn';
  if (policy === 'off') return '';
  const pct = member?.contextPct;
  const compacts = Number(member?.compactCount || 0);
  if (pct == null) return '';
  const warnPct = Number(swarmState?.contextWarnPct ?? CONTEXT_WARN_PCT);
  const repeatCount = Number(swarmState?.contextRepeatCompactCount ?? CONTEXT_REPEAT_COMPACT_COUNT);
  const repeatPct = Number(swarmState?.contextRepeatCompactPct ?? CONTEXT_REPEAT_COMPACT_PCT);
  const repeatedHigh = compacts >= repeatCount && pct >= repeatPct;
  const singleHigh = pct >= warnPct;
  if (!repeatedHigh && !singleHigh) return '';

  if (policy === 'allow-self-fork') {
    return `Context Health Notice: Your context usage is **${pct}%** (compacted ${compacts}×). Project policy authorizes **in-place session rollover** when degraded: persist settled facts to Shared Memory (\`memory_write\`), then call \`member_rollover({ summary: "<concise handoff notes>" })\` to archive this session and seamlessly continue in a fresh context window keeping your exact name, role, leadership, and worktree.`;
  }
  return `Context Health Notice: Your context usage is **${pct}%** (compacted ${compacts}×). Keep replies concise and persist critical conclusions in Shared Memory (\`memory_write\`) so the human can compact or roll over your session cleanly.`;
}

function formatBlindRoundNotice(blindRound) {
  if (!blindRound || blindRound.status !== 'open') return '';
  return `Blind Independent Round #${blindRound.id}: You are answering **independently** alongside teammates (${(blindRound.participants || []).map((m) => `@${m}`).join(', ')}). Your reply stays hidden from peers until everyone submits so no one anchors on another's answer. Pass \`to: []\` (do NOT wake teammates yet) and present your own independent analysis directly.`;
}

function formatReplyScopeNotice(replyScope, tasks = []) {
  if (!replyScope) return '';
  const lines = [];
  if (replyScope.taskId != null) {
    const q = (tasks || []).find((t) => t.id === replyScope.taskId);
    const title = q ? `「${q.title}」` : '';
    lines.push(
      `Quest Discussion Room (#${replyScope.taskId}${title}): Your reply automatically stays inside Quest #${replyScope.taskId}'s dedicated room (visible only to this Quest's participants + human) so unrelated council members are not polluted.`
    );
  }
  const targets = (replyScope.visibilityTargets || []).map((m) => `@${m}`).join(', ');
  if (replyScope.visibility === 'only' && replyScope.taskId == null) {
    lines.push(
      `Reply Scope: This turn's default reply stays **PRIVATE (${targets})** (human always sees all). Only pass \`visibility: "public"\` in \`board_post\` when intentionally broadcasting to the full team.`
    );
  } else if (replyScope.visibility === 'except') {
    lines.push(
      `Reply Scope: This turn's default reply stays **HIDDEN FROM ${targets}**. Only pass \`visibility: "public"\` in \`board_post\` when intentionally broadcasting to everyone.`
    );
  }
  return lines.join('\n');
}

function formatFloorNotice(member, swarmState) {
  const fq = swarmState?.floorQueue;
  if (!fq || fq.current !== member?.name) return '';
  const rest = Array.isArray(fq.remaining) ? fq.remaining : [];
  if (rest.length > 0) {
    return `Ordered Floor Queue: You currently hold the floor; ${rest.map((m) => `@${m}`).join(', ')} will speak in order right after you finish. Keep your point focused on your own specialty (pass \`to: []\` — the next speaker wakes automatically), or call \`board_pass({ reason })\` if you have nothing to add.`;
  }
  return `Ordered Floor Queue: You are the final speaker in this ordered round. Read the earlier teammates' replies above; add only genuinely new perspective/critique, or call \`board_pass({ reason })\` silently if already covered.`;
}

/**
 * Build the per-turn user prompt.
 */
export function buildTurnPrompt({
  member,
  swarmState,
  roster,
  tasks = [],
  linkedProjects = [],
  deltaPosts,
  sharedMemory,
  replyScope = null,
  blindRound = null,
  isFirstTurn,
  useMcpTools = true,
  inlineSystemInstructions = false,
}) {
  const parts = [];
  const blindNotice = formatBlindRoundNotice(blindRound);
  const scopeNotice = blindNotice ? '' : formatReplyScopeNotice(replyScope, tasks);
  const floorNotice = blindNotice ? '' : formatFloorNotice(member, swarmState);
  const contextNotice = formatContextHealthNotice(member, swarmState);

  if (inlineSystemInstructions && isFirstTurn) {
    parts.push(buildSystemInstructions({ member, swarmState, linkedProjects, useMcpTools }), '');
  }

  if (isFirstTurn) {
    const sharedExcerpt =
      sharedMemory.content.length > 6000
        ? `${sharedMemory.content.slice(0, 6000)}\n...(truncated; call memory_read() for full text)`
        : sharedMemory.content;

    parts.push(
      `# Swarm Turn — @${member.name}`,
      swarmState.swarmGoal ? `**Project Goal:** ${swarmState.swarmGoal}` : '',
      leadershipLine(member, swarmState.leaderMemberId),
      member.handoffSummary
        ? `\n## Session Handoff From Previous Context (Archived #${(member.sessionHistory || []).length})\n${member.handoffSummary}`
        : '',
      ``,
      `## Active Team Roster`,
      formatRoster(roster, swarmState.leaderMemberId),
      ``,
      `## Shared Task Board`,
      formatTasks(tasks),
      linkedProjects.length ? `\n## Authorized Linked Projects\n${formatLinkedProjects(linkedProjects)}` : '',
      ``,
      `## Shared Project Memory (rev ${sharedMemory.rev})`,
      sharedExcerpt,
      ``,
      `## Recent Board Posts`,
      formatPosts(deltaPosts, { memberName: member.name, floorQueue: swarmState?.floorQueue }),
      blindNotice ? `\n${blindNotice}` : '',
      floorNotice ? `\n${floorNotice}` : '',
      scopeNotice ? `\n${scopeNotice}` : '',
      contextNotice ? `\n${contextNotice}` : '',
      ``,
      `Proceed with your turn as @${member.name}.`
    );
    return parts.filter((x) => x !== undefined).join('\n');
  }

  const sharedChanged = sharedMemory.rev > member.lastSeenSharedRev;
  parts.push(
    `# Swarm Update for @${member.name}`,
    `Current identity: @${member.name} — Role: ${member.role}${member.readonly ? ' (READ-ONLY)' : ''}`,
    member.brief ? `Current ownership brief: ${member.brief}` : '',
    `Auto-dispatch budget: ${swarmState.autoDispatchesUsed}/${swarmState.maxAutoDispatches}.`,
    leadershipLine(member, swarmState.leaderMemberId),
    swarmState.swarmGoal ? `Project Goal: ${swarmState.swarmGoal}` : '',
    `Active roster:\n${formatRoster(roster, swarmState.leaderMemberId)}`,
    tasks.length ? `Task board:\n${formatTasks(tasks)}` : '',
    linkedProjects.length ? `Authorized linked projects:\n${formatLinkedProjects(linkedProjects)}` : ''
  );

  if (sharedChanged) {
    parts.push(
      `Note: Shared memory updated to rev ${sharedMemory.rev} (by ${sharedMemory.updatedBy}). Call \`memory_read()\` if relevant.`
    );
  }

  parts.push(
    ``,
    `## New Board Posts Since Your Last Turn`,
    formatPosts(deltaPosts, { memberName: member.name, floorQueue: swarmState?.floorQueue }),
    blindNotice ? `\n${blindNotice}` : '',
    floorNotice ? `\n${floorNotice}` : '',
    scopeNotice ? `\n${scopeNotice}` : '',
    contextNotice ? `\n${contextNotice}` : '',
    ``,
    `Respond concisely and post your update via \`board_post\` (pass \`to: []\` if no teammate needs to act next), or call \`board_pass\` silently if nothing in your domain needs input.`
  );
  return parts.filter(Boolean).join('\n');
}
