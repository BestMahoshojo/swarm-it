import path from 'node:path';

export const STATE_DIR_NAME = '.swarm-it';
export const DB_FILE_NAME = 'hub.sqlite';
export const RUNTIME_FILE_NAME = 'runtime.json';
export const MEMORY_DIR_NAME = 'memory';
export const PRIVATE_MEMORY_DIR_NAME = 'private';
export const SHARED_MEMORY_FILE_NAME = 'shared.md';
export const LOGS_DIR_NAME = 'logs';
export const WORKTREES_DIR_NAME = 'worktrees';

export const DEFAULT_MAX_AUTO_DISPATCHES = 12;
export const DEFAULT_MAX_MEMBERS = 8;
export const DEFAULT_TURN_TIMEOUT_MS = 10 * 60 * 1000; // 10 minutes
export const AGY_STARTUP_GATE_TIMEOUT_MS = 20 * 1000; // 20 seconds

export const VALID_ENGINES = new Set(['agy', 'codex', 'mock']);
export const VALID_WORKSPACES = new Set(['inherit', 'worktree']);
export const RESERVED_NAMES = new Set(['all', 'human', 'user', 'system', 'swarm']);

export const DEFAULT_MODELS = {
  agy: 'gemini-4-neon-medium',
  codex: 'gpt-6.2-sol',
  mock: 'mock-1',
};

export const DEFAULT_EFFORTS = {
  agy: 'medium',
  codex: 'high',
  mock: 'medium',
};

export const SUGGESTED_MODELS = {
  agy: [
    'gemini-4-neon-high',
    'gemini-4-neon-xhigh',
    'gemini-4-neon-medium',
    'gemini-4-carbon-high',
    'gemini-helium-high',
    'gemini-4-hydrogen-medium',
    'claude-opus-5-5-high',
    'claude-sonnet-5-5-high',
  ],
  codex: ['gpt-6.2-sol', 'gpt-6.2-terra', 'gpt-6.2-astra', 'gpt-6.2-luna'],
};

export const TEAM_PRESETS = {
  duo: {
    label: 'Gemini + Codex Duo (Recommended)',
    description: 'Gemini coordinator + Gemini builder (isolated worktree) + Codex reviewer/verifier.',
    members: [
      {
        name: 'coordinator',
        engine: 'agy',
        model: DEFAULT_MODELS.agy,
        effort: 'medium',
        workspace: 'inherit',
        readonly: false,
        role: 'Swarm Coordinator',
        brief:
          'You coordinate this single-project Swarm. Break user goals into concrete, non-overlapping tasks, delegate to @gemini-dev and @codex-rev (or spawn extra specialists if genuinely needed), record agreed architecture/decisions in shared memory, resolve disagreements concisely, and report final verified outcomes to the human.',
      },
      {
        name: 'gemini-dev',
        engine: 'agy',
        model: DEFAULT_MODELS.agy,
        effort: 'high',
        workspace: 'worktree',
        readonly: false,
        role: 'Gemini Implementation Engineer',
        brief:
          'You are the Gemini implementation engineer working in your assigned workspace. Read shared memory before coding, keep personal scratch notes in private memory, implement clean changes with tests, and post concise diffs/test results mentioning @codex-rev or @coordinator.',
      },
      {
        name: 'codex-rev',
        engine: 'codex',
        model: DEFAULT_MODELS.codex,
        effort: 'high',
        workspace: 'inherit',
        readonly: true,
        role: 'Codex Reviewer & Verifier',
        brief:
          'You are the GPT/Codex reviewer and verifier. Inspect diffs, architecture, edge cases, and real test outputs rigorously without bikeshedding. Separate real correctness/safety blockers from minor notes, keep working notes in private memory, record key verified facts in shared memory, and reply concisely mentioning @gemini-dev or @coordinator.',
      },
    ],
  },
  builders: {
    label: 'Parallel Builders (Gemini + Codex)',
    description: 'Coordinator + Gemini builder (worktree) + Codex builder (worktree) working in parallel.',
    members: [
      {
        name: 'coordinator',
        engine: 'agy',
        model: DEFAULT_MODELS.agy,
        effort: 'medium',
        workspace: 'inherit',
        readonly: false,
        role: 'Swarm Coordinator',
        brief:
          'Coordinate parallel implementation across @gemini-dev and @codex-dev in separate worktrees so they never collide on the same files. Record shared contracts in shared memory and synthesize verified results.',
      },
      {
        name: 'gemini-dev',
        engine: 'agy',
        model: DEFAULT_MODELS.agy,
        effort: 'high',
        workspace: 'worktree',
        readonly: false,
        role: 'Gemini Builder',
        brief:
          'Implement assigned modules cleanly in your isolated worktree, verify with tests, keep personal notes in private memory, and hand off via @mentions on the board.',
      },
      {
        name: 'codex-dev',
        engine: 'codex',
        model: DEFAULT_MODELS.codex,
        effort: 'high',
        workspace: 'worktree',
        readonly: false,
        role: 'Codex Builder',
        brief:
          'Implement assigned modules cleanly in your isolated worktree, verify with tests, keep personal notes in private memory, and hand off via @mentions on the board.',
      },
    ],
  },
  empty: {
    label: 'Blank Swarm',
    description: 'Start with an empty roster and add members manually.',
    members: [],
  },
};

export function getStatePaths(projectRoot) {
  const root = path.resolve(projectRoot);
  const stateDir = path.join(root, STATE_DIR_NAME);
  const memoryDir = path.join(stateDir, MEMORY_DIR_NAME);
  const privateMemoryDir = path.join(memoryDir, PRIVATE_MEMORY_DIR_NAME);
  return {
    projectRoot: root,
    stateDir,
    dbPath: path.join(stateDir, DB_FILE_NAME),
    runtimePath: path.join(stateDir, RUNTIME_FILE_NAME),
    memoryDir,
    sharedMemoryPath: path.join(memoryDir, SHARED_MEMORY_FILE_NAME),
    privateMemoryDir,
    logsDir: path.join(stateDir, LOGS_DIR_NAME),
    worktreesDir: path.join(stateDir, WORKTREES_DIR_NAME),
  };
}

export function normalizeMemberName(raw) {
  const cleaned = String(raw || '')
    .trim()
    .replace(/^@+/, '')
    .toLowerCase();
  if (!/^[a-z0-9][a-z0-9_-]{0,31}$/.test(cleaned)) {
    throw new Error(
      `Invalid member name "${raw}". Use 1-32 lowercase letters, digits, hyphens, or underscores starting with a letter/digit.`
    );
  }
  if (RESERVED_NAMES.has(cleaned)) {
    throw new Error(`Member name "${cleaned}" is reserved.`);
  }
  return cleaned;
}

/**
 * Parse @mentions from markdown text while ignoring fenced code blocks,
 * inline code spans, email-like strings, and blockquote lines.
 */
export function parseMentionsFromText(text, { knownNames = null, exclude = null } = {}) {
  if (!text || typeof text !== 'string') return [];
  // Strip fenced code blocks (```...``` or ~~~...~~~)
  let stripped = text.replace(/(^|\n)(```|~~~)[\s\S]*?\n\2[ \t]*(?=\n|$)/g, '\n');
  // Strip inline code spans (`...`)
  stripped = stripped.replace(/`[^`\n]+`/g, ' ');
  // Strip markdown blockquote lines
  stripped = stripped
    .split('\n')
    .filter((line) => !/^\s*>/.test(line))
    .join('\n');

  const found = new Set();
  const re = /(?:^|[\s([{"'，。！？：；、])@([a-zA-Z0-9][a-zA-Z0-9_-]{0,31})\b/g;
  let match;
  while ((match = re.exec(stripped)) !== null) {
    const name = match[1].toLowerCase();
    if (exclude && name === exclude.toLowerCase()) continue;
    if (name === 'all') {
      found.add('all');
      continue;
    }
    if (knownNames && !knownNames.has(name)) continue;
    found.add(name);
  }
  return [...found];
}
