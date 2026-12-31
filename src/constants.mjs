import path from 'node:path';

export const STATE_DIR_NAME = '.swarm-it';
export const DB_FILE_NAME = 'hub.sqlite';
export const RUNTIME_FILE_NAME = 'runtime.json';
export const MEMORY_DIR_NAME = 'memory';
export const PRIVATE_MEMORY_DIR_NAME = 'private';
export const SHARED_MEMORY_FILE_NAME = 'shared.md';
export const CHARTER_FILE_NAME = 'SWARM.md';
export const LOGS_DIR_NAME = 'logs';
export const WORKTREES_DIR_NAME = 'worktrees';
export const ATTACHMENTS_DIR_NAME = 'attachments';

export const DEFAULT_MAX_AUTO_DISPATCHES = 12;
export const DEFAULT_MAX_MEMBERS = 8;
export const DEFAULT_TURN_TIMEOUT_SEC = 600; // 10 minutes
export const DEFAULT_TURN_TIMEOUT_MS = DEFAULT_TURN_TIMEOUT_SEC * 1000;
export const AGY_STARTUP_GATE_TIMEOUT_MS = 20 * 1000; // 20 seconds

export const VALID_ENGINES = new Set(['agy', 'codex', 'mock']);
export const VALID_WORKSPACES = new Set(['inherit', 'worktree']);
export const VALID_APPROVAL_MODES = new Set(['native', 'auto-safe', 'ask-human', 'auto-all']);
export const VALID_RUNTIME_MODES = new Set(['persistent', 'batch']);
export const VALID_CONTEXT_OVERFLOW_POLICIES = new Set(['warn', 'allow-self-fork', 'off']);

export const CONTEXT_WARN_PCT = 75;
export const CONTEXT_REPEAT_COMPACT_COUNT = 2;
export const CONTEXT_REPEAT_COMPACT_PCT = 60;
export const MAX_QUEST_REVISIONS = 2;

export const REALISTIC_MEMBER_NAMES_ZH = [
  // 星辰与宇宙
  '天狼星', '织女星', '参宿四', '北落师门', '猎户座', '仙女座', '半人马', '卡西尼', '旅行者', '哈勃',
  // 科幻、文学、影视与艺术
  '三体', '面壁者', '罗辑', '章北海', '沙丘', '索拉里斯', '银翼杀手', '星际穿越', '盗梦空间',
  '银河漫游', '百年孤独', '星月夜', '巴别塔', '黑客帝国', '尼奥', '异形', '疯狂麦克斯',
  '福尔摩斯', '唐吉诃德', '莫比乌斯', '普罗米修斯', '阿西莫夫', '图灵', '达芬奇',
  // 游戏与动漫角色
  '格拉多斯', '塞尔达', '林克', '黑神话', '空洞骑士', '艾尔登', '杰洛特', '奎托斯',
  '瓦力', '龙猫', '千寻', '风之谷', '幽灵公主', '初号机', '高达', '路飞', '索隆',
  '柯南', '皮卡丘', '马里奥', '史莱姆', '派蒙', '银狼', '卡夫卡', '赛博朋克',
  // 模型别称与互联网/技术哲学梗
  '哈基米', '双子星', '克总', '大聪明', '茶皮提', '橡皮鸭', '薛定谔的猫', '奥卡姆剃刀',
  '拉普拉斯妖', '缸中之脑', '忒修斯之船', '图灵机', '炼丹师', '赛博打工人', '卷王', '硅基生物',
];

export const REALISTIC_MEMBER_NAMES_EN = [
  // Stars & Cosmos
  'sirius', 'vega', 'altair', 'rigel', 'polaris', 'antares', 'orion', 'lyra', 'cassini', 'voyager',
  // Books, Film & Art
  'solaris', 'dune', 'blade-runner', 'interstellar', 'babel', 'starry-night', 'odyssey', 'neuromancer',
  'foundation', 'inception', 'matrix', 'neo', 'wallfacer', 'holmes', 'quixote', 'mobius', 'prometheus',
  'asimov', 'turing', 'davinci', 'hal9000', 'marvin',
  // Games & Anime
  'glados', 'wheatley', 'zelda', 'link', 'geralt', 'kratos', 'hollow-knight', 'elden', 'walle',
  'totoro', 'chihiro', 'eva01', 'gundam', 'luffy', 'zoro', 'conan', 'pikachu', 'mario', 'slime',
  'paimon', 'silver-wolf', 'kafka', 'kirby', 'samus',
  // AI Nicknames, Dev Memes & Philosophy
  'hakimi', 'gemini-twin', 'claude-boss', 'rubber-duck', 'ockham', 'laplace', 'schrodinger',
  'theseus', 'clippy', 'token-goblin', 'alchemist', 'silicon-cat',
];

export function pickRandomMemberName(existingNames = [], { lang = 'zh' } = {}) {
  const taken = new Set(
    (existingNames || []).map((n) => String(n || '').trim().replace(/^@+/, '').toLowerCase())
  );
  const pool = lang === 'en' ? REALISTIC_MEMBER_NAMES_EN : REALISTIC_MEMBER_NAMES_ZH;
  const available = pool.filter((n) => !taken.has(n.toLowerCase()));
  if (available.length > 0) {
    return available[Math.floor(Math.random() * available.length)];
  }
  const fallbackPool = lang === 'en' ? REALISTIC_MEMBER_NAMES_ZH : REALISTIC_MEMBER_NAMES_EN;
  const fallbackAvail = fallbackPool.filter((n) => !taken.has(n.toLowerCase()));
  if (fallbackAvail.length > 0) {
    return fallbackAvail[Math.floor(Math.random() * fallbackAvail.length)];
  }
  for (let i = 2; i < 1000; i += 1) {
    const candidate = `${pool[0]}${i}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
  return `member-${Date.now().toString(36).slice(-4)}`;
}

/**
 * Per-member native security/approval policies mapped 1:1 to each official agent runtime.
 * Swarm it does not implement its own approval engine; it passes the official mode/policy directly.
 */
export const NATIVE_POLICIES = {
  agy: [
    { id: 'native', label: 'AGY Default (Follow Native Settings)', labelZh: '跟随 AGY 默认设置' },
    { id: 'default', label: 'Default — Ask per AGY permissions', labelZh: 'Default（按 AGY 权限规则询问）' },
    { id: 'accept-edits', label: 'Accept Edits — Auto-approve workspace edits', labelZh: 'Accept Edits（工作区编辑免确认）' },
    { id: 'auto', label: 'Auto — Approve safe actions, ask irreversible', labelZh: 'Auto（自动放行安全操作，高危询问）' },
    { id: 'plan', label: 'Plan — Read-only planning mode', labelZh: 'Plan（只读规划模式）' },
  ],
  codex: [
    { id: 'native', label: 'Codex Default (~/.codex/config.toml)', labelZh: '跟随 Codex 默认设置（~/.codex/config.toml）' },
    { id: 'codex:read-only', label: 'Read-Only (read-only · on-request)', labelZh: '只读模式（read-only · on-request）' },
    { id: 'codex:workspace-on-request', label: 'Workspace Write · Ask (on-request)', labelZh: '工作区写入 · 按需审批（on-request）' },
    { id: 'codex:workspace-never', label: 'Workspace Write · Auto (never ask)', labelZh: '工作区写入 · 自动批准（never）' },
    { id: 'codex:full-access', label: 'Full Access (danger-full-access · never)', labelZh: '完全访问（danger-full-access · never）' },
  ],
};

export const VALID_NATIVE_POLICIES = new Set([
  'native',
  ...NATIVE_POLICIES.agy.map((p) => p.id),
  ...NATIVE_POLICIES.codex.map((p) => p.id),
]);

export function normalizeNativePolicy(raw, engine = null) {
  const val = String(raw || 'native').trim();
  if (!val || val === 'native') return 'native';
  if (!VALID_NATIVE_POLICIES.has(val)) {
    throw new Error(`Invalid nativePolicy "${val}".`);
  }
  if (engine && NATIVE_POLICIES[engine] && !NATIVE_POLICIES[engine].some((p) => p.id === val)) {
    return 'native';
  }
  return val;
}
export const VALID_TASK_STATUSES = new Set(['pending', 'in_progress', 'in_review', 'done', 'blocked']);
export const VALID_LINK_MODES = new Set(['ro', 'rw']);
export const VALID_CROSS_PROJECT_MODES = new Set(['off', 'ro', 'rw']);
export const RESERVED_NAMES = new Set(['all', 'human', 'user', 'system', 'swarm']);

export const PRESET_ALIASES = {
  codex: 'codex-lead',
  agy: 'agy-lead',
  gemini: 'agy-lead',
  peer: 'peers',
  blank: 'empty',
};

export const APPROVAL_MODE_ALIASES = {
  native: 'native',
  default: 'native',
  agent: 'native',
  safe: 'auto-safe',
  ask: 'ask-human',
  human: 'ask-human',
  all: 'auto-all',
};

export function resolvePresetName(raw) {
  const key = String(raw || 'empty').trim().toLowerCase();
  return PRESET_ALIASES[key] || key;
}

export const ROLE_PRESETS = [
  {
    id: 'architect',
    role: 'Chief Architect',
    roleZh: '架构工程师',
    readonly: false,
    brief:
      'Represent system architecture in the project council. Debate trade-offs, define clean module boundaries and API contracts, record settled specs in Shared Memory, issue/review Quests, and delegate heavy exploration to your native subagents.',
  },
  {
    id: 'implementer',
    role: 'Implementation Lead',
    roleZh: '实施工程师',
    readonly: false,
    brief:
      'Own end-to-end delivery and engineering execution. Claim assigned Quests, execute implementation & tests via your native tools/subagents without spamming intermediate logs to the council, and call `task_submit` once verified.',
  },
  {
    id: 'designer',
    role: 'Design Director',
    roleZh: '设计总监',
    readonly: false,
    brief:
      'Own product UX, interaction flows, information hierarchy, and visual craft. Debate requirements in council, review UI deliverables against clarity & usability criteria, and avoid unnecessary complexity.',
  },
  {
    id: 'frontend',
    role: 'Frontend Lead',
    roleZh: '前端工程师',
    readonly: false,
    brief:
      'Own client architecture, state management, interactive UI, and browser verification. Coordinate API contracts with Backend/Architect in council and execute frontend Quests cleanly via native tools.',
  },
  {
    id: 'backend',
    role: 'Backend Lead',
    roleZh: '后端工程师',
    readonly: false,
    brief:
      'Own server architecture, data models, concurrency safety, security, and automated tests. Coordinate contracts in council and deliver verified backend Quests via native tools.',
  },
  {
    id: 'reviewer',
    role: 'Principal Reviewer',
    roleZh: '代码审查官',
    readonly: true,
    brief:
      'Serve as an independent read-only Quest reviewer. Audit submitted diffs for real bugs, edge cases, and contract compliance; approve via `task_review` when solid or reject with crisp actionable fixes.',
  },
  {
    id: 'assistant',
    role: 'Council Secretary (Optional)',
    roleZh: '协作秘书（可选）',
    readonly: true,
    brief:
      'Optional read-only council secretary. Help organize Quests, distill meeting conclusions into Shared Memory, and adjust council roster upon human direction. Never edit source files directly.',
  },
];

export function resolveApprovalMode(raw) {
  const key = String(raw || 'native').trim().toLowerCase();
  return APPROVAL_MODE_ALIASES[key] || key;
}

export const DEFAULT_MODELS = {
  agy: 'gemini-4-neon-high',
  codex: 'gpt-6.3-astra',
  mock: 'mock-1',
};

export const DEFAULT_EFFORTS = {
  agy: 'high',
  codex: 'high',
  mock: 'medium',
};

export const NATIVE_EFFORTS = {
  codex: [
    { id: 'native', label: 'Default (~/.codex/config.toml)', short: 'Default' },
    { id: 'low', label: 'Low', short: 'Low' },
    { id: 'medium', label: 'Medium', short: 'Medium' },
    { id: 'high', label: 'High', short: 'High' },
    { id: 'xhigh', label: 'XHigh', short: 'XHigh' },
    { id: 'max', label: 'Max', short: 'Max' },
    { id: 'ultra', label: 'Ultra', short: 'Ultra' },
    { id: 'persistent', label: 'Persistent', short: 'Persistent' },
  ],
  agy: [
    { id: 'native', label: 'Default (Follow Model)', short: 'Default' },
    { id: 'none', label: 'None', short: 'None' },
    { id: 'low', label: 'Low', short: 'Low' },
    { id: 'medium', label: 'Medium', short: 'Medium' },
    { id: 'high', label: 'High', short: 'High' },
    { id: 'xhigh', label: 'XHigh', short: 'XHigh' },
    { id: 'max', label: 'Max', short: 'Max' },
  ],
};

export const SUGGESTED_MODELS = {
  agy: [
    'gemini-4-neon-high',
    'gemini-4-neon-xhigh',
    'gemini-4-neon-medium',
    'gemini-4-neon-low',
    'gemini-4-carbon-high',
    'gemini-4-carbon-medium',
    'gemini-helium-high',
    'gemini-helium-xhigh',
    'gemini-4-hydrogen-high',
    'gemini-4-hydrogen-medium',
    'gemini-pro-orchestrator-neon',
    'claude-opus-5-5-high',
    'claude-sonnet-5-5-high',
  ],
  codex: [
    'gpt-6.3-astra',
    'gpt-6.2-astra',
    'gpt-6.2-sol',
    'gpt-6.1-terra',
    'gpt-6.1-sol',
    'gpt-6-astra',
    'gpt-6-sol',
    'gpt-6-luna',
  ],
};

export const MEMBER_AVATAR_COLORS = [
  'emerald',
  'indigo',
  'amber',
  'rose',
  'violet',
  'cyan',
  'teal',
  'orange',
];

export const VALID_AVATAR_COLORS = new Set(MEMBER_AVATAR_COLORS);

export function pickAutoAvatarColor(usedColors = [], name = '') {
  const used = new Set((usedColors || []).filter((c) => VALID_AVATAR_COLORS.has(c)));
  for (const color of MEMBER_AVATAR_COLORS) {
    if (!used.has(color)) return color;
  }
  let h = 0;
  for (const ch of String(name || 'm')) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return MEMBER_AVATAR_COLORS[h % MEMBER_AVATAR_COLORS.length];
}

export const TEAM_PRESETS = {
  'codex-lead': {
    label: 'Codex Lead (GPT leads Gemini + Codex)',
    description: 'Codex leads planning & reviews; Gemini & Codex build in parallel worktrees.',
    leader: 'codex-lead',
    members: [
      {
        name: 'codex-lead',
        avatarColor: 'emerald',
        engine: 'codex',
        model: DEFAULT_MODELS.codex,
        effort: 'high',
        workspace: 'inherit',
        readonly: false,
        role: 'Codex Swarm Leader',
        brief:
          'You lead this mixed-engine Swarm. Break project goals into concrete tasks on the shared task board, delegate to @gemini-dev and @codex-dev (or spawn/fork specialists when needed), record settled architecture decisions in shared memory, resolve disagreements, verify work, and report final outcomes.',
      },
      {
        name: 'gemini-dev',
        avatarColor: 'indigo',
        engine: 'agy',
        model: DEFAULT_MODELS.agy,
        effort: 'high',
        workspace: 'worktree',
        readonly: false,
        role: 'Gemini Engineer',
        brief:
          'Implement assigned tasks cleanly in your isolated worktree leveraging your native AGY skills, browser, and tools. Record verified interfaces/decisions in shared memory and hand off via @mentions.',
      },
      {
        name: 'codex-dev',
        avatarColor: 'amber',
        engine: 'codex',
        model: DEFAULT_MODELS.codex,
        effort: 'high',
        workspace: 'worktree',
        readonly: false,
        role: 'Codex Engineer',
        brief:
          'Implement assigned tasks and deep verification tests cleanly in your isolated worktree using your native Codex skills, memory, and tools. Update task statuses and collaborate with @gemini-dev and @codex-lead on the shared board.',
      },
    ],
  },
  'agy-lead': {
    label: 'AGY Lead (Gemini leads Gemini + Codex)',
    description: 'Gemini leads coordination; Gemini builds in worktree; Codex reviews & verifies.',
    leader: 'agy-lead',
    members: [
      {
        name: 'agy-lead',
        avatarColor: 'violet',
        engine: 'agy',
        model: DEFAULT_MODELS.agy,
        effort: 'medium',
        workspace: 'inherit',
        readonly: false,
        role: 'Gemini Swarm Leader',
        brief:
          'You lead this mixed-engine Swarm. Break user goals into concrete tasks on the shared task board, delegate implementation and verification across @gemini-dev and @codex-rev (or spawn/fork specialists if needed), maintain shared memory decisions, and synthesize verified outcomes.',
      },
      {
        name: 'gemini-dev',
        avatarColor: 'indigo',
        engine: 'agy',
        model: DEFAULT_MODELS.agy,
        effort: 'high',
        workspace: 'worktree',
        readonly: false,
        role: 'Gemini Implementation Engineer',
        brief:
          'Implement assigned changes with tests in your isolated worktree. Read shared memory before coding, leverage your native AGY skills/tools, and post concise diffs/test results mentioning @codex-rev or @agy-lead.',
      },
      {
        name: 'codex-rev',
        avatarColor: 'rose',
        engine: 'codex',
        model: DEFAULT_MODELS.codex,
        effort: 'high',
        workspace: 'inherit',
        readonly: true,
        role: 'Codex Reviewer & Verifier',
        brief:
          'Perform rigorous independent code reviews, edge-case hunting, and test verification without bikeshedding. Separate real correctness/safety blockers from minor notes, record verified facts in shared memory, and reply via @mentions.',
      },
    ],
  },
  peers: {
    label: 'Peer Swarm (Leaderless Gemini × Codex)',
    description: 'Equal Gemini & Codex peers self-organizing via atomic Task Board claims and direct @mentions.',
    leader: null,
    members: [
      {
        name: 'gemini-dev',
        avatarColor: 'indigo',
        engine: 'agy',
        model: DEFAULT_MODELS.agy,
        effort: 'high',
        workspace: 'worktree',
        readonly: false,
        role: 'Gemini Peer Engineer',
        brief:
          'Collaborate as an equal peer alongside @codex-dev. Use the shared task board (`task_create`, `task_claim`, `task_update`) to avoid duplicated work, record agreed contracts in shared memory, review each other constructively, and escalate unresolved disagreements after 2 rounds to the human.',
      },
      {
        name: 'codex-dev',
        avatarColor: 'emerald',
        engine: 'codex',
        model: DEFAULT_MODELS.codex,
        effort: 'high',
        workspace: 'worktree',
        readonly: false,
        role: 'Codex Peer Engineer',
        brief:
          'Collaborate as an equal peer alongside @gemini-dev. Use the shared task board (`task_create`, `task_claim`, `task_update`) to coordinate disjoint workstreams, record verified facts in shared memory, cross-review teammate diffs, and escalate unresolved disagreements after 2 rounds to the human.',
      },
    ],
  },
  duo: {
    label: 'Gemini + Codex Duo (alias of AGY Lead)',
    description: 'AGY leader + Gemini builder (worktree) + Codex reviewer/verifier.',
    leader: 'agy-lead',
    members: null, // Resolved dynamically to agy-lead members
  },
  empty: {
    label: 'Blank Swarm',
    description: 'Start with an empty roster and add Gemini or Codex members manually.',
    leader: null,
    members: [],
  },
};

// Wire duo alias cleanly
TEAM_PRESETS.duo.members = TEAM_PRESETS['agy-lead'].members;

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
    charterRootPath: path.join(projectRoot, CHARTER_FILE_NAME),
    charterStatePath: path.join(stateDir, CHARTER_FILE_NAME),
    logsDir: path.join(stateDir, LOGS_DIR_NAME),
    worktreesDir: path.join(stateDir, WORKTREES_DIR_NAME),
    attachmentsDir: path.join(stateDir, ATTACHMENTS_DIR_NAME),
  };
}

export const DEFAULT_SWARM_CHARTER_TEMPLATE = `# SWARM.md — Project Rules & Collaboration Charter

> Project-specific conventions automatically loaded by every AI member (Codex & Gemini) on this Swarm. Edit freely like \`AGENTS.md\`.

## Project Conventions
- Tech stack, directory structure, and key invariants:
  - (Add project-specific rules here)

## Git & Parallel Coding Rules
- Use isolated \`worktree\` branches when multiple writers edit code in parallel; never push directly to remote unless explicitly requested.
- Keep commits small and scoped to one Quest; run tests before \`task_submit\`.
- Never revert or overwrite uncommitted changes from teammates or the human.

## Verification & Quality Bar
- Run the project test / lint command before marking any Quest complete.
- Report concrete evidence (commands run, pass/fail counts, file paths) instead of claims.
`;

export function normalizeMemberName(raw) {
  const cleaned = String(raw || '')
    .trim()
    .replace(/^@+/, '')
    .toLowerCase();
  if (!/^[\p{L}\p{N}][\p{L}\p{N}_-]{0,31}$/u.test(cleaned)) {
    throw new Error(
      `Invalid member name "${raw}". Use 1-32 letters (English/CJK), digits, hyphens, or underscores without spaces.`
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
 * Supports both ASCII and Unicode/CJK member names (e.g. `@主控帮我看下`).
 */
export function parseMentionsFromText(text, { knownNames = null, exclude = null } = {}) {
  if (!text || typeof text !== 'string') return [];
  let stripped = text.replace(/(^|\n)(```|~~~)[\s\S]*?\n\2[ \t]*(?=\n|$)/g, '\n');
  stripped = stripped.replace(/`[^`\n]+`/g, ' ');
  stripped = stripped
    .split('\n')
    .filter((line) => !/^\s*>/.test(line))
    .join('\n');

  const found = new Set();
  const excludedLower = exclude ? String(exclude).toLowerCase() : null;

  if (knownNames) {
    const candidates = ['all', ...[...knownNames].map((n) => String(n).toLowerCase())]
      .filter((n, idx, arr) => n && arr.indexOf(n) === idx)
      .sort((a, b) => b.length - a.length);
    const lowerText = stripped.toLowerCase();
    for (let i = 0; i < lowerText.length; i += 1) {
      if (lowerText[i] !== '@') continue;
      if (i > 0 && /[\w.%+-]/.test(lowerText[i - 1])) continue;
      const after = lowerText.slice(i + 1);
      for (const name of candidates) {
        if (!after.startsWith(name)) continue;
        const nextChar = after[name.length] || '';
        // For ASCII-ending handles, require non-word boundary so `@dev` never matches `@dev-2` or `@developer`
        if (/[a-z0-9_-]$/.test(name) && nextChar && /[a-z0-9_-]/i.test(nextChar)) continue;
        if (excludedLower && name === excludedLower) break;
        found.add(name);
        i += name.length;
        break;
      }
    }
    return [...found];
  }

  const re = /(?:^|[^\w.%+-])@([\p{L}\p{N}][\p{L}\p{N}_-]{0,31})/gu;
  let match;
  while ((match = re.exec(stripped)) !== null) {
    const name = match[1].toLowerCase();
    if (excludedLower && name === excludedLower) continue;
    found.add(name);
  }
  return [...found];
}

export const POST_VISIBILITIES = ['public', 'only', 'except', 'human_only'];
export const VALID_POST_VISIBILITIES = new Set(POST_VISIBILITIES);

function parseTargetList(raw) {
  const arr = Array.isArray(raw)
    ? raw
    : typeof raw === 'string' && raw.trim()
      ? raw.split(',')
      : [];
  const out = [];
  const seen = new Set();
  for (const item of arr) {
    const name = String(item || '').trim().replace(/^@+/, '').toLowerCase();
    if (!name || name === 'all' || name === 'human' || name === 'system' || seen.has(name)) continue;
    seen.add(name);
    out.push(name);
  }
  return out;
}

function rawListMentionsHuman(raw) {
  const arr = Array.isArray(raw)
    ? raw
    : typeof raw === 'string' && raw.trim()
      ? raw.split(',')
      : [];
  return arr.some((item) => {
    const n = String(item || '').trim().replace(/^@+/, '').toLowerCase();
    return n === 'human' || n === 'user' || n === '用户';
  });
}

/**
 * Normalize and validate post visibility (`public` | `only` | `except` | `human_only`).
 * Fail-closed: never silently downgrades `only`, `except`, or `human_only` to `public`.
 * For AI authors, `visibility: 'human_only'` or `visibleTo: ['human']` maps canonically to
 * `{ visibility: 'only', visibilityTargets: [author] }` (visible ONLY to that AI and the human).
 */
export function normalizeVisibility({
  visibility = null,
  visibleTo = null,
  hiddenFrom = null,
  visibilityTargets = null,
  knownNames = null,
  author = null,
} = {}) {
  const parsedVisibleTo = parseTargetList(visibleTo);
  const parsedHiddenFrom = parseTargetList(hiddenFrom);
  const wantsHumanTarget = rawListMentionsHuman(visibleTo);
  if ((parsedVisibleTo.length > 0 || wantsHumanTarget) && parsedHiddenFrom.length > 0) {
    throw new Error('Specify either visible_to ("only") or hidden_from ("except"), not both.');
  }

  let mode = visibility != null && String(visibility).trim() !== ''
    ? String(visibility).trim().toLowerCase()
    : parsedVisibleTo.length > 0
      ? 'only'
      : wantsHumanTarget
        ? 'human_only'
        : parsedHiddenFrom.length > 0
          ? 'except'
          : 'public';

  if (!VALID_POST_VISIBILITIES.has(mode)) {
    throw new Error(`Invalid visibility "${visibility}". Expected one of: ${POST_VISIBILITIES.join(', ')}.`);
  }

  if (mode === 'public') {
    return { visibility: 'public', visibilityTargets: [] };
  }

  const authorLower =
    author && author !== 'human' && author !== 'system'
      ? String(author).trim().replace(/^@+/, '').toLowerCase()
      : null;

  if (mode === 'human_only') {
    if (!authorLower) {
      throw new Error('Visibility "human_only" can only be used by AI members replying privately to the human.');
    }
    return { visibility: 'only', visibilityTargets: [authorLower] };
  }

  let rawTargets = parseTargetList(
    visibilityTargets != null
      ? visibilityTargets
      : mode === 'only'
        ? parsedVisibleTo
        : parsedHiddenFrom
  );

  if (knownNames) {
    const unknown = rawTargets.filter((name) => !knownNames.has(name));
    if (unknown.length > 0) {
      throw new Error(`Unknown visibility target member(s): ${unknown.map((n) => `@${n}`).join(', ')}.`);
    }
  }

  if (mode === 'only') {
    // Keep AI-to-AI private channels symmetric by including the member author in targets
    if (authorLower && (!knownNames || knownNames.has(authorLower)) && !rawTargets.includes(authorLower)) {
      rawTargets.push(authorLower);
    }
    if (rawTargets.length === 0) {
      throw new Error('Private visibility ("only") requires at least one valid member target.');
    }
  } else if (mode === 'except') {
    if (authorLower) {
      rawTargets = rawTargets.filter((name) => name !== authorLower);
    }
    if (rawTargets.length === 0) {
      throw new Error('Hidden visibility ("except") requires at least one member to hide from.');
    }
  }

  return { visibility: mode, visibilityTargets: [...new Set(rawTargets)] };
}

/**
 * Single source of truth for whether a viewer can read a board post.
 * Humans and system always have full visibility; members see their own posts plus allowed scopes.
 */
export function canMemberSeePost(viewer, post) {
  if (!post) return false;
  if (!viewer || viewer === 'human' || viewer === 'system') return true;
  const v = String(viewer).trim().replace(/^@+/, '').toLowerCase();
  if (!v) return true;
  if (String(post.author || '').toLowerCase() === v) return true;
  const vis = post.visibility || 'public';
  const targets = Array.isArray(post.visibilityTargets) ? post.visibilityTargets : [];
  if (vis === 'only') return targets.includes(v);
  if (vis === 'except') return !targets.includes(v);
  return true;
}

/**
 * Determine the default reply visibility for a member's turn based on visible delta posts.
 * Scans backwards for the newest post that actually directed/triggered this member so an
 * unrelated public post cannot leak a private DM reply onto the public board.
 */
export function resolveTurnReplyScope({ memberName, deltaPosts = [], leaderMemberId = null } = {}) {
  const me = String(memberName || '').trim().replace(/^@+/, '').toLowerCase();
  const nonSystem = (Array.isArray(deltaPosts) ? deltaPosts : []).filter(
    (p) => p && p.kind !== 'system' && String(p.author || '').toLowerCase() !== me
  );

  for (let i = nonSystem.length - 1; i >= 0; i -= 1) {
    const p = nonSystem[i];
    const mentions = Array.isArray(p.mentions) ? p.mentions : [];
    const vis = p.visibility || 'public';
    const targeted =
      mentions.includes(me) ||
      mentions.includes('all') ||
      vis === 'only' ||
      (p.authorEngine === 'human' && mentions.length === 0 && leaderMemberId === me);
    if (targeted) {
      return {
        visibility: vis,
        visibilityTargets: Array.isArray(p.visibilityTargets) ? [...p.visibilityTargets] : [],
        taskId: p.taskId ?? null,
      };
    }
  }

  const fallback = nonSystem[nonSystem.length - 1];
  if (fallback && (fallback.visibility === 'only' || fallback.visibility === 'except' || fallback.taskId != null)) {
    return {
      visibility: fallback.visibility || 'public',
      visibilityTargets: Array.isArray(fallback.visibilityTargets) ? [...fallback.visibilityTargets] : [],
      taskId: fallback.taskId ?? null,
    };
  }
  return { visibility: 'public', visibilityTargets: [], taskId: null };
}
