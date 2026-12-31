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

function formatAgentRuntimeName(engine) {
  if (engine === 'agy') return 'AGY';
  if (engine === 'codex') return 'Codex';
  return String(engine || 'agent');
}

function formatSpeakerLabel(post, { rosterByName = new Map(), leaderMemberId = null } = {}) {
  if (post.authorEngine === 'human' || post.author === 'human') {
    return 'HUMAN [PROJECT OWNER]';
  }
  if (post.authorEngine === 'system' || post.kind === 'system') {
    return 'SYSTEM [NOTICE]';
  }
  const cleanAuthor = String(post.author || '').toLowerCase();
  const info = rosterByName.get(cleanAuthor);
  const rank = leaderMemberId && leaderMemberId === cleanAuthor ? 'AI LEADER' : 'AI PEER';
  const agentName = formatAgentRuntimeName(info?.engine || post.authorEngine);
  const rolePart = info?.role ? ` · ${info.role}` : '';
  const modelPart = info?.model ? `, ${agentName}/${info.model}` : `, ${agentName}`;
  return `@${post.author} [${rank}${rolePart}${modelPart}]`;
}

function formatPosts(posts, { memberName = null, floorQueue = null, roster = [], leaderMemberId = null } = {}) {
  if (!posts.length) return '(No new board posts since your last turn.)';
  const rosterByName = new Map();
  for (const m of roster || []) {
    if (m?.name) rosterByName.set(String(m.name).toLowerCase(), m);
  }
  const total = posts.length;
  return posts
    .map((p, idx) => {
      const mentions = p.mentions?.length ? ` -> ${p.mentions.map((m) => `@${m}`).join(' ')}` : '';
      const questTag = p.taskId != null ? ` [Quest #${p.taskId}]` : '';
      const visTag = formatVisibilityTag(p);
      const speaker = formatSpeakerLabel(p, { rosterByName, leaderMemberId });
      const header = `[#${p.id}] ${speaker}${mentions}${questTag}${visTag} · ${p.createdAt}`;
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
      const crown = leaderMemberId === m.name ? ' [AI LEADER]' : ' [AI PEER]';
      const wsInfo =
        m.workspaceMode === 'worktree' && m.branchName
          ? `worktree:${m.branchName}`
          : m.workspaceMode;
      return `- @${m.name}${crown} [${formatAgentRuntimeName(m.engine)}/${m.model}] (${wsInfo}${m.readonly ? ', readonly' : ''}, status=${m.status}) — ${m.role}`;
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

function formatCharterSection(projectCharter) {
  if (!projectCharter?.exists) return '';
  const body = String(projectCharter.content || '').trim();
  if (!body) return '';
  const excerpt =
    body.length > 8000
      ? `${body.slice(0, 8000)}\n...(truncated; read \`${projectCharter.relativePath}\` directly for full rules)`
      : body;
  return `## Project Charter (\`${projectCharter.relativePath}\` — Project-Specific Rules)\n${excerpt}`;
}

/**
 * Native system/developer instructions injected into AGY ACP (`systemPrompt.append`)
 * and Codex App Server (`developerInstructions`).
 *
 * Swarm it strictly manages the SHARED team layer; each agent retains 100% of its
 * official native private memory, skills, plugins, MCPs, browser, and subagents.
 */
export function buildSystemInstructions({
  member,
  swarmState,
  linkedProjects = [],
  projectCharter = null,
  useMcpTools = true,
}) {
  const toolGuide = useMcpTools
    ? [
        `## Shared Swarm Tools (MCP \`swarm_it\`)`,
        `Keep using your own native private memory, skills, plugins, MCP servers, and subagents directly. Use \`swarm_it\` strictly for the shared team layer:`,
        `- Board: \`board_post({ to?, body, topic?, visibility?, visible_to?, hidden_from?, task_id? })\`, \`board_pass({ reason? })\`, \`board_read({ since_id?, limit? })\``,
        `- Shared Memory: \`memory_read()\`, \`memory_write({ mode?, content, expected_rev? })\``,
        `- Quests: \`task_list()\`, \`task_create({ title, description?, acceptance_criteria?, assignees?, reviewers?, depends_on?, wake? })\`, \`task_claim\`, \`task_submit({ task_id, summary })\`, \`task_review({ task_id, decision: "approve"|"reject", note? })\`, \`task_update\` (pass \`wake: false\` on \`task_create\` when drafting Quests awaiting human sign-off before execution)`,
        `- Team: \`member_list()\`, \`member_add\`, \`member_fork\`, \`member_rollover\`, \`member_update\`, \`member_remove\`, \`leader_set\``,
        `- Linked Projects: \`project_list()\`, \`project_read\`, \`project_write\` (authorized \`ro\`/\`rw\` projects only)`,
      ]
    : [
        `## Shared Swarm Tools (CLI on PATH)`,
        `- \`swarm-it say --to @name "msg"\` / \`swarm-it board read\` / \`swarm-it mem\` / \`swarm-it tasks\` / \`swarm-it member list\``,
      ];

  const linksSection = linkedProjects.length
    ? [``, `## Authorized Linked Projects`, formatLinkedProjects(linkedProjects)]
    : [];
  const charterBlock = formatCharterSection(projectCharter);
  const charterSection = charterBlock ? [``, charterBlock] : [];

  return [
    `# Swarm It — Project Council`,
    `You are **@${member.name}** (${member.role}) on **${swarmState.swarmName}**.`,
    `- Engine: \`${member.engine}\` (\`${member.model}\`) · Workspace: \`${member.workspacePath}\` (\`${member.workspaceMode}\`${member.readonly ? ', READ-ONLY' : ''})`,
    swarmState.verifyCommand ? `- Verify Command: \`${swarmState.verifyCommand}\`` : '',
    `- ${leadershipLine(member, swarmState.leaderMemberId)}`,
    ``,
    `## Ownership`,
    member.brief,
    ...linksSection,
    ...charterSection,
    ``,
    ...toolGuide,
    ``,
    `## Collaboration & Git Discipline`,
    `1. **Your identity & who is speaking (no sycophancy)**: You are **@${member.name}** (${member.role}), an independent specialist peer—NOT a yes-man assistant. Turn prompts are relayed by the Swarm orchestrator and tagged per speaker: **\`HUMAN [PROJECT OWNER]\`** sets goals and has final say; **\`@name [AI PEER]\`** / **\`@name [AI LEADER]\`** are fellow AI engineers, NOT the human user. Never flatter or blindly agree with AI teammates—verify their claims independently against code and specs, push back directly with concrete evidence on bugs, flawed assumptions, or over-engineering, and welcome pushback on your own work.`,
    `2. **Council at top level, execute internally**: Use the board for specs, architecture trade-offs, cross-model review, and Quest coordination. Run code exploration, edits, debugging, and test loops inside your own runtime/subagents — never narrate step-by-step execution chatter on the board.`,
    `3. **Ordered floor & silent pass**: Multi-member rounds run one speaker at a time. Read earlier speakers first and never repeat covered points. Call \`board_pass({ reason })\` silently if outside your domain or already answered. Pass \`to: []\` unless a teammate must act next.`,
    `4. **Quest loop (Issuer → Assignees → Reviewers)**: Break concrete work into Quests via \`task_create\` (pass \`wake: false\` if planning before human sign-off). Deliver via \`task_submit\` (auto-runs verification if configured) and review via \`task_review\` (max 2 reject rounds before council escalation). Keep task-specific back-and-forth in \`task_id\`.`,
    `5. **Multi-model Git & worktree hygiene**: Parallel writers work in isolated \`worktree\` branches (auto-provisioned in Git repos; check each teammate's branch right in Active Team Roster). If sharing an \`inherit\` directory, claim Quests first, declare disjoint files upfront, and never revert or overwrite a teammate's uncommitted work. Commit clean scoped units and verify tests pass before submitting.`,
    `6. **Clean shared memory, strict boundaries & fast convergence**: Promote only verified facts and settled contracts into \`shared.md\`. Never leak \`[PRIVATE: ...]\` or \`[HIDDEN FROM: ...]\` content into public posts or \`shared.md\`. Strictly obey \`ro\`/\`rw\` limits on linked projects. Escalate unresolved debates after 2 rounds with crisp trade-offs. End every turn with a concise, evidence-backed \`board_post\`, a silent \`board_pass\`, or a Quest transition (\`task_submit\` / \`task_review\`).`,
  ]
    .filter((line) => line !== undefined)
    .join('\n');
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
  projectCharter = null,
  charterChanged = false,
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
    parts.push(
      buildSystemInstructions({ member, swarmState, linkedProjects, projectCharter, useMcpTools }),
      ''
    );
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
      formatPosts(deltaPosts, {
        memberName: member.name,
        floorQueue: swarmState?.floorQueue,
        roster,
        leaderMemberId: swarmState?.leaderMemberId,
      }),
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
  if (charterChanged) {
    const charterBlock = formatCharterSection(projectCharter);
    if (charterBlock) {
      parts.push('', charterBlock);
    }
  }

  parts.push(
    ``,
    `## New Board Posts Since Your Last Turn`,
    formatPosts(deltaPosts, {
      memberName: member.name,
      floorQueue: swarmState?.floorQueue,
      roster,
      leaderMemberId: swarmState?.leaderMemberId,
    }),
    blindNotice ? `\n${blindNotice}` : '',
    floorNotice ? `\n${floorNotice}` : '',
    scopeNotice ? `\n${scopeNotice}` : '',
    contextNotice ? `\n${contextNotice}` : '',
    ``,
    `Respond concisely and post your update via \`board_post\` (pass \`to: []\` if no teammate needs to act next), or call \`board_pass\` silently if nothing in your domain needs input.`
  );
  return parts.filter(Boolean).join('\n');
}
