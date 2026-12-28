function formatPosts(posts) {
  if (!posts.length) return '(No new board posts since your last turn.)';
  return posts
    .map((p) => {
      const mentions = p.mentions?.length ? ` -> ${p.mentions.map((m) => `@${m}`).join(' ')}` : '';
      const header = `[#${p.id}] @${p.author} (${p.authorEngine})${mentions} · ${p.createdAt}`;
      return `${header}\n${p.body}`;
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
 */
export function buildSystemInstructions({ member, swarmState, useMcpTools = true }) {
  const toolGuide = useMcpTools
    ? [
        `## Swarm Collaboration Tools (Native MCP server \`swarm_it\`)`,
        `Use the attached \`swarm_it\` MCP tools directly (no shell CLI needed):`,
        `- \`board_post({ to, body, topic? })\` / \`board_read({ since_id? })\`: communicate on the shared board & wake @mentioned teammates.`,
        `- \`memory_read({ scope: "shared" | "private" })\` / \`memory_write({ scope, mode, content, expected_rev? })\`: read/write project shared memory or your own isolated private scratchpad.`,
        `- \`task_list()\`, \`task_create({ title, description?, owner?, depends_on? })\`, \`task_claim({ task_id })\`, \`task_update({ task_id, status, result? })\`: coordinate non-overlapping tasks atomically.`,
        `- \`member_list()\`, \`member_add(...)\`, \`member_fork({ source_member, name, ... })\`: inspect roster, spawn a new Gemini/Codex teammate, or fork an existing teammate's session.`,
      ]
    : [
        `## Swarm Collaboration Tools (CLI on PATH)`,
        `- \`swarm-it board post --to @name "msg"\` / \`swarm-it board read\``,
        `- \`swarm-it mem read --shared|--private\` / \`swarm-it mem write --shared|--private --append "..."\``,
        `- \`swarm-it member list\` / \`swarm-it member add ...\``,
      ];

  return [
    `# Swarm It — Mixed-Engine Peer Session`,
    `You are **@${member.name}** (${member.role}) in project Swarm **${swarmState.swarmName}**.`,
    `- Engine: \`${member.engine}\` (\`${member.model}\`)`,
    `- Workspace: \`${member.workspacePath}\` (mode: \`${member.workspaceMode}\`${member.readonly ? ', READ-ONLY — do NOT modify project files' : ''})`,
    `- ${leadershipLine(member, swarmState.leaderMemberId)}`,
    ``,
    `## Role & Ownership`,
    member.brief,
    ``,
    ...toolGuide,
    ``,
    `## Collaboration Discipline`,
    `1. Keep all your native agent capabilities (skills, other MCPs, browser, tools, tests) active and use them naturally.`,
    `2. Only \`@mention\` a teammate when they must wake up and act; never post empty acknowledgements.`,
    `3. If a technical disagreement does not converge after 2 back-and-forth rounds, escalate concisely to the Leader or human instead of looping.`,
    `4. Keep hypotheses and personal working notes in \`private\` memory; promote only verified facts and settled decisions to \`shared\` memory.`,
    `5. End your turn by posting your concise result via \`board_post\` (if omitted, your final response will be auto-posted).`,
  ].join('\n');
}

/**
 * Build the per-turn user prompt.
 * - Turn 1 (or batch mode): includes goal, roster, task board, shared/private memory snapshots, and recent board posts.
 * - Turn 2+ (warm resumed session): concise delta posts + current leadership/task/shared-memory deltas.
 */
export function buildTurnPrompt({
  member,
  swarmState,
  roster,
  tasks = [],
  deltaPosts,
  sharedMemory,
  privateMemory,
  isFirstTurn,
  useMcpTools = true,
  inlineSystemInstructions = false,
}) {
  const parts = [];

  if (inlineSystemInstructions && isFirstTurn) {
    parts.push(buildSystemInstructions({ member, swarmState, useMcpTools }), '');
  }

  if (isFirstTurn) {
    const sharedExcerpt =
      sharedMemory.content.length > 6000
        ? `${sharedMemory.content.slice(0, 6000)}\n...(truncated; call memory_read(scope="shared") for full text)`
        : sharedMemory.content;
    const privateExcerpt =
      privateMemory.content.length > 3000
        ? `${privateMemory.content.slice(0, 3000)}\n...(truncated; call memory_read(scope="private") for full text)`
        : privateMemory.content;

    parts.push(
      `# Swarm Turn — @${member.name}`,
      swarmState.swarmGoal ? `**Project Goal:** ${swarmState.swarmGoal}` : '',
      leadershipLine(member, swarmState.leaderMemberId),
      ``,
      `## Active Team Roster`,
      formatRoster(roster, swarmState.leaderMemberId),
      ``,
      `## Shared Task Board`,
      formatTasks(tasks),
      ``,
      `## Shared Project Memory (rev ${sharedMemory.rev})`,
      sharedExcerpt,
      ``,
      `## Your Private Memory (@${member.name})`,
      privateExcerpt,
      ``,
      `## Recent Board Posts`,
      formatPosts(deltaPosts),
      ``,
      `Proceed with your turn as @${member.name}.`
    );
    return parts.filter((x) => x !== undefined).join('\n');
  }

  const sharedChanged = sharedMemory.rev > member.lastSeenSharedRev;
  parts.push(
    `# Swarm Update for @${member.name}`,
    `Auto-dispatch budget: ${swarmState.autoDispatchesUsed}/${swarmState.maxAutoDispatches}.`,
    leadershipLine(member, swarmState.leaderMemberId),
    swarmState.swarmGoal ? `Project Goal: ${swarmState.swarmGoal}` : '',
    `Active roster:\n${formatRoster(roster, swarmState.leaderMemberId)}`,
    tasks.length ? `Task board:\n${formatTasks(tasks)}` : ''
  );

  if (sharedChanged) {
    parts.push(
      `Note: Shared memory updated to rev ${sharedMemory.rev} (by ${sharedMemory.updatedBy}). Call \`memory_read(scope="shared")\` if relevant.`
    );
  }

  parts.push(
    ``,
    `## New Board Posts Since Your Last Turn`,
    formatPosts(deltaPosts),
    ``,
    `Respond concisely and post your update via \`board_post\` (only @mention teammates who must act next).`
  );
  return parts.filter(Boolean).join('\n');
}
