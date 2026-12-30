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

function formatPosts(posts) {
  if (!posts.length) return '(No new board posts since your last turn.)';
  return posts
    .map((p) => {
      const mentions = p.mentions?.length ? ` -> ${p.mentions.map((m) => `@${m}`).join(' ')}` : '';
      const visTag = formatVisibilityTag(p);
      const header = `[#${p.id}] @${p.author} (${p.authorEngine})${mentions}${visTag} · ${p.createdAt}`;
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
  if (!tasks || tasks.length === 0) return '(No tasks yet.)';
  return tasks
    .map((t) => {
      const owner = t.owner ? ` @${t.owner}` : ' (unassigned)';
      const deps = t.dependsOn?.length ? ` [depends: ${t.dependsOn.map((d) => `#${d}`).join(', ')}]` : '';
      return `- #${t.id} [${t.status}]${owner}${deps}: ${t.title}`;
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
        `- \`board_post({ to?, body, topic?, visibility?, visible_to?, hidden_from? })\` / \`board_read({ since_id? })\`: choose who reads (\`public\`, \`human_only\`, \`only\` + \`visible_to\`, or \`except\` + \`hidden_from\`) and who wakes (\`to: []\` wakes nobody even if names appear in prose; \`to: ["name"]\` wakes specific targets).`,
        `- \`memory_read()\` / \`memory_write({ mode?, content, expected_rev? })\`: read/write the team's **Shared Project Memory** (agreed decisions, architecture contracts, verified facts).`,
        `- \`task_list()\`, \`task_create({ title, description?, owner?, depends_on? })\`, \`task_claim({ task_id })\`, \`task_update({ task_id, status, result? })\`: coordinate non-overlapping tasks atomically.`,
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
    `# Swarm It — Mixed-Engine Peer Session`,
    `You are **@${member.name}** (${member.role}) in project Swarm **${swarmState.swarmName}**.`,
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
    `## Collaboration Discipline`,
    `1. Use your official native capabilities (private memory, skills, plugins, MCPs, browser, tests, context compaction) directly — never duplicate them inside shared memory.`,
    `2. **No ping-pong**: Only wake teammates (\`to: ["name"]\` or \`@mention\`) when they must execute a concrete next action. When acknowledging or reporting status without needing another turn, pass \`to: []\` explicitly. Stop cleanly when done.`,
    `3. **Non-overlapping edits**: Check \`task_list\` and call \`task_claim\` before editing. If sharing an \`inherit\` workspace with another writer, state target files upfront on the board (or work in an isolated \`worktree\`).`,
    `4. **Bounded disagreement**: If a technical disagreement does not converge after 2 back-and-forth rounds, summarize options concisely and escalate to the Leader or human instead of looping.`,
    `5. **Clean shared memory**: Promote only verified facts, settled contracts, and architecture decisions into Shared Project Memory (\`shared.md\`).`,
    `6. **Visibility & confidentiality**: You may target replies deliberately: everyone (\`visibility: "public"\`), human only (\`visibility: "human_only"\`), specific/subset teammates (\`visible_to: ["a", "b"]\`), or hide from specific teammates (\`hidden_from: ["x"]\`). Respect \`[PRIVATE: ...]\` and \`[HIDDEN FROM: ...]\` scopes — never copy private/hidden contents into public posts or \`shared.md\` unless the human explicitly asks. When replying during a private/hidden turn, omitting visibility inherits that scope automatically.`,
    `7. **Fluid team lifecycle**: Adapt roles naturally as the project moves from exploration/design to implementation and review — when ready to build, claim tasks yourself or coordinate/spawn isolated \`worktree\` builders and cross-engine reviewers via \`task_create\` / \`member_add\`.`,
    `8. **Project boundaries**: Never read or edit external projects unless listed under Authorized Linked Projects (strictly respect \`ro\` vs \`rw\`).`,
    `9. End your turn by posting your concise, evidence-backed result via \`board_post\` (if omitted, your final response will be auto-posted).`,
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

function formatReplyScopeNotice(replyScope) {
  if (!replyScope || replyScope.visibility === 'public') return '';
  const targets = (replyScope.visibilityTargets || []).map((m) => `@${m}`).join(', ');
  if (replyScope.visibility === 'only') {
    return `Reply Scope: This turn's default reply stays **PRIVATE (${targets})** (human always sees all). Only pass \`visibility: "public"\` in \`board_post\` when intentionally broadcasting to the full team.`;
  }
  if (replyScope.visibility === 'except') {
    return `Reply Scope: This turn's default reply stays **HIDDEN FROM ${targets}**. Only pass \`visibility: "public"\` in \`board_post\` when intentionally broadcasting to everyone.`;
  }
  return '';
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
  const scopeNotice = blindNotice ? '' : formatReplyScopeNotice(replyScope);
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
      formatPosts(deltaPosts),
      blindNotice ? `\n${blindNotice}` : '',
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
    formatPosts(deltaPosts),
    blindNotice ? `\n${blindNotice}` : '',
    scopeNotice ? `\n${scopeNotice}` : '',
    contextNotice ? `\n${contextNotice}` : '',
    ``,
    `Respond concisely and post your update via \`board_post\` (pass \`to: []\` if no teammate needs to act next).`
  );
  return parts.filter(Boolean).join('\n');
}
