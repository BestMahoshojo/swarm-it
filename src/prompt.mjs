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

function formatRoster(members) {
  return members
    .filter((m) => m.status !== 'killed')
    .map(
      (m) =>
        `- @${m.name} [${m.engine}/${m.model}] (${m.workspaceMode}${m.readonly ? ', readonly' : ''}, status=${m.status}) — ${m.role}`
    )
    .join('\n');
}

/**
 * Build the turn prompt for a member.
 * - Turn 1 (no sessionId yet): full Swarm protocol + brief + shared/private memory pointers + initial board.
 * - Turn 2+ (resuming existing session): concise delta board posts + shared memory change notice.
 */
export function buildTurnPrompt({
  member,
  swarmState,
  roster,
  deltaPosts,
  sharedMemory,
  privateMemory,
  isFirstTurn,
}) {
  if (isFirstTurn) {
    const sharedExcerpt =
      sharedMemory.content.length > 6000
        ? `${sharedMemory.content.slice(0, 6000)}\n...(truncated; run \`swarm-it mem read --shared\` for full text)`
        : sharedMemory.content;
    const privateExcerpt =
      privateMemory.content.length > 3000
        ? `${privateMemory.content.slice(0, 3000)}\n...(truncated; run \`swarm-it mem read --private\` for full text)`
        : privateMemory.content;

    return [
      `# Swarm It — Team Member Session`,
      `You are **@${member.name}** (${member.role}) in project Swarm **${swarmState.swarmName}**.`,
      `- Engine: \`${member.engine}\` (\`${member.model}\`)`,
      `- Workspace: \`${member.workspacePath}\` (mode: \`${member.workspaceMode}\`${member.readonly ? ', read-only — do NOT edit project files' : ''})`,
      ``,
      `## Your Role & Brief`,
      member.brief,
      ``,
      `## Active Team Roster`,
      formatRoster(roster),
      ``,
      `## How to Collaborate (Swarm CLI — already on PATH)`,
      `Your shell environment already carries \`SWARM_IT_URL\`, \`SWARM_IT_TOKEN\`, and \`SWARM_IT_TURN_ID\`.`,
      `- Post to the shared board & wake teammates:`,
      `  \`swarm-it board post --to @name1,@name2 "your concise update"\` (or pipe multiline via \`--stdin\`)`,
      `- Read board history: \`swarm-it board read --since <id>\``,
      `- Read/write **project shared memory** (decisions, interfaces, verified facts):`,
      `  \`swarm-it mem read --shared\``,
      `  \`swarm-it mem write --shared --append "concise agreed fact or decision"\``,
      `- Read/write **your private memory** (scratchpad, hypotheses — isolated to @${member.name}):`,
      `  \`swarm-it mem read --private\``,
      `  \`swarm-it mem write --private --append "personal working note"\``,
      `- Spawn a new specialist teammate (use sparingly, only when genuinely needed):`,
      `  \`swarm-it member add --name <slug> --engine <agy|codex> --workspace <inherit|worktree> --role "<role>" --brief "<clear ownership>" --wake\``,
      `- Inspect team status: \`swarm-it member list\``,
      ``,
      `## Collaboration Rules`,
      `1. Only \`@mention\` a teammate when you actually need them to wake up and act. Do not post empty acknowledgements ("thanks", "agreed").`,
      `2. If you disagree with a teammate after 2 back-and-forth rounds, escalate concisely to \`@coordinator\` or the human instead of looping.`,
      `3. Keep your private hypotheses in private memory; promote only verified facts and settled decisions into shared memory.`,
      `4. Always finish your turn by posting your result to the board via \`swarm-it board post\` (if you omit it, your final text response will be auto-posted).`,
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
      `Proceed with your turn as @${member.name}.`,
    ].join('\n');
  }

  const sharedChanged = sharedMemory.rev > member.lastSeenSharedRev;
  const lines = [
    `# Swarm Update for @${member.name}`,
    `Auto-dispatch budget: ${swarmState.autoDispatchesUsed}/${swarmState.maxAutoDispatches}.`,
    `Active roster:`,
    formatRoster(roster),
  ];
  if (sharedChanged) {
    lines.push(
      ``,
      `Note: Shared memory updated to rev ${sharedMemory.rev} (by ${sharedMemory.updatedBy}). Run \`swarm-it mem read --shared\` if relevant.`
    );
  }
  lines.push(
    ``,
    `## New Board Posts Since Your Last Turn`,
    formatPosts(deltaPosts),
    ``,
    `Respond concisely and post your update via \`swarm-it board post --to ...\` (only @mention teammates who must act next).`
  );
  return lines.join('\n');
}
