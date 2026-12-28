import { execFile } from 'node:child_process';
import { SwarmClient } from './client.mjs';
import { findRunningProject, listRunningProjects } from './registry.mjs';

const ESC = '\x1b';
const ANSI_RE = /\x1b\[[0-9;]*[A-Za-z]/g;

const C = {
  reset: `${ESC}[0m`,
  bold: `${ESC}[1m`,
  dim: `${ESC}[2m`,
  inv: `${ESC}[7m`,
  fgBlack: `${ESC}[30m`,
  fgRed: `${ESC}[31m`,
  fgGreen: `${ESC}[32m`,
  fgYellow: `${ESC}[33m`,
  fgBlue: `${ESC}[34m`,
  fgMagenta: `${ESC}[35m`,
  fgCyan: `${ESC}[36m`,
  fgWhite: `${ESC}[37m`,
  fgGray: `${ESC}[90m`,
  fgBrightCyan: `${ESC}[96m`,
  fgBrightGreen: `${ESC}[92m`,
  fgBrightYellow: `${ESC}[93m`,
  bgBar: `${ESC}[48;5;24m`,
  bgPrefix: `${ESC}[48;5;136m`,
  bgSubtle: `${ESC}[48;5;236m`,
  bgAlert: `${ESC}[48;5;94m`,
  bgSel: `${ESC}[48;5;25m`,
};

export function stripAnsi(str) {
  return String(str ?? '').replace(ANSI_RE, '');
}

function isWideCodePoint(cp) {
  return (
    cp >= 0x1100 &&
    (cp <= 0x115f ||
      cp === 0x2329 ||
      cp === 0x232a ||
      (cp >= 0x2e80 && cp <= 0x3247 && cp !== 0x303f) ||
      (cp >= 0x3250 && cp <= 0x4dbf) ||
      (cp >= 0x4e00 && cp <= 0xa4c6) ||
      (cp >= 0xa960 && cp <= 0xa97c) ||
      (cp >= 0xac00 && cp <= 0xd7a3) ||
      (cp >= 0xf900 && cp <= 0xfaff) ||
      (cp >= 0xfe10 && cp <= 0xfe19) ||
      (cp >= 0xfe30 && cp <= 0xfe6b) ||
      (cp >= 0xff01 && cp <= 0xff60) ||
      (cp >= 0xffe0 && cp <= 0xffe6) ||
      (cp >= 0x1f300 && cp <= 0x1faff) ||
      (cp >= 0x20000 && cp <= 0x3fffd))
  );
}

export function charDisplayWidth(ch) {
  if (!ch) return 0;
  const cp = ch.codePointAt(0);
  if (cp <= 0x1f || (cp >= 0x7f && cp <= 0x9f)) return 0;
  return isWideCodePoint(cp) ? 2 : 1;
}

export function displayWidth(str) {
  let w = 0;
  for (const ch of stripAnsi(str)) {
    w += charDisplayWidth(ch);
  }
  return w;
}

export function truncateVisible(str, maxWidth, ellipsis = '…') {
  if (maxWidth <= 0) return '';
  if (displayWidth(str) <= maxWidth) return str;
  const ellW = displayWidth(ellipsis);
  const target = Math.max(0, maxWidth - ellW);
  let out = '';
  let w = 0;
  let i = 0;
  const raw = String(str ?? '');
  while (i < raw.length) {
    if (raw[i] === ESC && raw[i + 1] === '[') {
      const m = /^\x1b\[[0-9;]*[A-Za-z]/.exec(raw.slice(i));
      if (m) {
        out += m[0];
        i += m[0].length;
        continue;
      }
    }
    const cp = raw.codePointAt(i);
    const ch = String.fromCodePoint(cp);
    const cw = charDisplayWidth(ch);
    if (w + cw > target) break;
    out += ch;
    w += cw;
    i += ch.length;
  }
  return `${out}${C.reset}${ellipsis}`;
}

export function tailVisible(str, maxWidth) {
  if (maxWidth <= 0) return '';
  if (displayWidth(str) <= maxWidth) return str;
  const chars = [...String(str ?? '')];
  let out = '';
  let w = 0;
  for (let i = chars.length - 1; i >= 0; i--) {
    const cw = charDisplayWidth(chars[i]);
    if (w + cw > maxWidth) break;
    out = chars[i] + out;
    w += cw;
  }
  return out;
}

export function padVisible(str, width) {
  const cut = truncateVisible(str, width);
  const pad = Math.max(0, width - displayWidth(cut));
  return `${cut}${' '.repeat(pad)}`;
}

export function wrapPlainText(text, maxWidth) {
  const width = Math.max(8, maxWidth);
  const result = [];
  for (const rawLine of String(text ?? '').split(/\r?\n/)) {
    if (!rawLine) {
      result.push('');
      continue;
    }
    let cur = '';
    let curW = 0;
    for (const ch of rawLine) {
      const cw = charDisplayWidth(ch);
      if (curW + cw > width && cur) {
        result.push(cur);
        cur = ch;
        curW = cw;
      } else {
        cur += ch;
        curW += cw;
      }
    }
    if (cur) result.push(cur);
  }
  return result.length ? result : [''];
}

function fmtShortTime(iso) {
  if (!iso) return '';
  try {
    const d = new Date(iso);
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
  } catch {
    return '';
  }
}

function engineColor(engine) {
  if (engine === 'agy') return C.fgBrightCyan;
  if (engine === 'codex') return C.fgBrightGreen;
  if (engine === 'human') return C.fgBrightYellow;
  return C.fgGray;
}

function openBrowserUrl(url) {
  const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'cmd' : 'xdg-open';
  const args = process.platform === 'win32' ? ['/c', 'start', '', url] : [url];
  execFile(cmd, args, () => {});
}

export const TUI_COMMANDS = [
  '/help',
  '/switch',
  '/new',
  '/lead',
  '/spawn',
  '/fork',
  '/steer',
  '/model',
  '/mem',
  '/task',
  '/link',
  '/unlink',
  '/pause',
  '/resume',
  '/view',
  '/open',
  '/clear',
  '/detach',
  '/quit',
];

const SIDE_PANES = ['roster', 'tasks', 'links', 'shared'];

function buildLeftPaneLines(st, width, height) {
  const lines = [];
  const tabs = [
    ['roster', '1:Team'],
    ['tasks', '2:Tasks'],
    ['links', '3:Links'],
    ['shared', '4:Mem'],
  ];
  const tabStr = tabs
    .map(([id, label]) => (st.sidePane === id ? `${C.bold}${C.fgBrightCyan}[${label}]${C.reset}` : `${C.dim}${label}${C.reset}`))
    .join(' ');
  lines.push(padVisible(` ${tabStr}`, width));
  lines.push(`${C.fgGray}${'─'.repeat(width)}${C.reset}`);

  const bodyH = Math.max(1, height - 2);
  const content = [];

  if (st.sidePane === 'roster') {
    const alive = (st.members || []).filter((m) => m.status !== 'killed');
    const leader = st.swarm?.leaderMemberId || null;
    if (!alive.length) {
      content.push(`${C.dim} (no active members)${C.reset}`);
      content.push(`${C.dim} /spawn name codex ...${C.reset}`);
    } else {
      for (const m of alive) {
        const dot =
          m.status === 'active'
            ? `${C.fgBrightGreen}●${C.reset}`
            : m.status === 'paused'
              ? `${C.fgBrightYellow}⏸${C.reset}`
              : `${C.fgGray}○${C.reset}`;
        const crown = leader === m.name ? `${C.fgBrightYellow}★${C.reset}` : ' ';
        const ec = engineColor(m.engine);
        content.push(` ${dot}${crown}${ec}@${m.name}${C.reset} ${C.dim}[${m.engine}]${C.reset}`);
        const act = st.activities?.[m.name] || m.currentActivity;
        if (m.status === 'active' && act) {
          content.push(`   ${C.fgGreen}⚡ ${act}${C.reset}`);
        } else {
          content.push(`   ${C.dim}${m.model} · ${m.totalTurns}t${m.readonly ? ' · ro' : ''}${C.reset}`);
        }
      }
    }
    const openTasks = (st.tasks || []).filter((t) => t.status !== 'done').length;
    const pendingApps = (st.pendingApprovals || []).filter((a) => a.status === 'pending').length;
    content.push('');
    content.push(`${C.fgGray} ───────────────${C.reset}`);
    content.push(` ${C.dim}Tasks open:${C.reset} ${openTasks}   ${C.dim}Links:${C.reset} ${(st.linkedProjects || []).length}`);
    if (pendingApps > 0) {
      content.push(` ${C.fgBrightYellow}⚠ Approvals: ${pendingApps} (^B a)${C.reset}`);
    }
  } else if (st.sidePane === 'tasks') {
    if (!st.tasks?.length) {
      content.push(`${C.dim} (no tasks yet)${C.reset}`);
      content.push(`${C.dim} /task Add something${C.reset}`);
    } else {
      for (const tsk of st.tasks) {
        const icon =
          tsk.status === 'done'
            ? `${C.fgGreen}✓${C.reset}`
            : tsk.status === 'in_progress'
              ? `${C.fgCyan}▶${C.reset}`
              : tsk.status === 'blocked'
                ? `${C.fgRed}!${C.reset}`
                : `${C.fgGray}○${C.reset}`;
        const owner = tsk.owner ? ` ${C.dim}@${tsk.owner}${C.reset}` : '';
        content.push(` ${icon} #${tsk.id} ${tsk.title}${owner}`);
      }
    }
  } else if (st.sidePane === 'links') {
    if (!st.linkedProjects?.length) {
      content.push(`${C.dim} (no linked projects)${C.reset}`);
      content.push(`${C.dim} /link <dir|name> rw${C.reset}`);
    } else {
      for (const l of st.linkedProjects) {
        const badge = l.mode === 'rw' ? `${C.fgBrightYellow}[RW]${C.reset}` : `${C.fgBrightCyan}[RO]${C.reset}`;
        const live = (st.runningProjects || []).some((p) => p.projectRoot === l.path);
        content.push(` ${badge} ${C.bold}${l.alias}${C.reset} ${live ? `${C.fgGreen}●${C.reset}` : `${C.dim}○${C.reset}`}`);
        content.push(`   ${C.dim}${l.path}${C.reset}`);
      }
    }
  } else if (st.sidePane === 'shared') {
    const raw = st.sharedMemory?.content || '(empty)';
    content.push(` ${C.dim}rev ${st.sharedMemory?.rev ?? 1}${C.reset}`);
    for (const ln of wrapPlainText(raw, Math.max(8, width - 2))) {
      content.push(` ${ln}`);
    }
  }

  for (let i = 0; i < bodyH; i++) {
    lines.push(padVisible(content[i] || '', width));
  }
  return lines;
}

function buildBoardPaneLines(st, width, height) {
  const lines = [];
  const posts = st.posts || [];
  const scrollHint = st.scrollOffset > 0 ? ` ${C.fgBrightYellow}[↑ +${st.scrollOffset}]${C.reset}` : '';
  const gitStr = st.git?.isGitRepo ? `${C.dim}git:${st.git.currentBranch || 'HEAD'}${C.reset}` : '';
  lines.push(
    padVisible(
      ` ${C.bold}SHARED BOARD${C.reset} ${C.dim}(${posts.length} posts)${C.reset} ${gitStr}${scrollHint}`,
      width
    )
  );
  lines.push(`${C.fgGray}${'─'.repeat(width)}${C.reset}`);

  const activeMembers = (st.members || []).filter((m) => m.status === 'active');
  const pendingApps = (st.pendingApprovals || []).filter((a) => a.status === 'pending');
  const reserveFooter = (activeMembers.length ? 1 : 0) + (pendingApps.length ? 1 : 0);
  const feedH = Math.max(1, height - 2 - reserveFooter);

  const feedLines = [];
  if (!posts.length) {
    const leader = st.swarm?.leaderMemberId;
    feedLines.push('');
    feedLines.push(`  ${C.bold}${C.fgBrightCyan}Ready to Swarm${C.reset}`);
    feedLines.push(
      leader
        ? `  ${C.dim}Type a message below (auto-routes to Leader @${leader}) or @mention teammates.${C.reset}`
        : `  ${C.dim}Peer mode active: @mention teammates or @all. Type /help or press ^B ? for shortcuts.${C.reset}`
    );
  } else {
    for (const p of posts) {
      const ec = engineColor(p.authorEngine);
      const mentions = (p.mentions || []).length
        ? ` ${C.fgGray}→${C.reset} ${C.fgMagenta}${p.mentions.map((m) => `@${m}`).join(' ')}${C.reset}`
        : '';
      const time = fmtShortTime(p.createdAt);
      feedLines.push(
        ` ${C.fgGray}#${p.id}${C.reset} ${C.bold}${ec}@${p.author}${C.reset} ${C.dim}[${p.authorEngine}]${C.reset}${mentions} ${C.fgGray}${time}${C.reset}`
      );
      for (const wrapped of wrapPlainText(p.body || '', Math.max(12, width - 4))) {
        feedLines.push(`   ${wrapped}`);
      }
      feedLines.push('');
    }
  }

  const maxScroll = Math.max(0, feedLines.length - feedH);
  const clampedScroll = Math.min(st.scrollOffset || 0, maxScroll);
  const endIdx = feedLines.length - clampedScroll;
  const startIdx = Math.max(0, endIdx - feedH);
  const visible = feedLines.slice(startIdx, endIdx);

  for (let i = 0; i < feedH; i++) {
    lines.push(padVisible(visible[i] || '', width));
  }

  if (activeMembers.length) {
    const summary = activeMembers
      .map((m) => `@${m.name}: ${st.activities?.[m.name] || m.currentActivity || 'working...'}`)
      .join(' │ ');
    lines.push(padVisible(`${C.bgSubtle}${C.fgBrightGreen} ⚡ ${summary}${C.reset}`, width));
  }

  if (pendingApps.length) {
    const a = pendingApps[0];
    lines.push(
      padVisible(
        `${C.bgAlert}${C.fgBrightYellow} ⚠ Approval #${a.id} (@${a.memberName}): ${a.title} — press ^B a${C.reset}`,
        width
      )
    );
  }

  return lines;
}

function overlayBox(baseLines, cols, rows, title, bodyLines) {
  const boxW = Math.min(Math.max(20, cols - 2), Math.max(44, Math.floor(cols * 0.72)));
  const innerW = Math.max(8, boxW - 4);
  const maxBody = Math.max(3, rows - 6);
  const shown = bodyLines.slice(0, maxBody);
  const boxH = shown.length + 4;
  const topRow = Math.max(1, Math.floor((rows - boxH) / 2));
  const leftCol = Math.max(0, Math.floor((cols - boxW) / 2));

  const titleSeg = truncateVisible(` ${title} `, Math.max(4, boxW - 5));
  const titleW = displayWidth(titleSeg);
  const topBorder = `${C.fgBrightCyan}╭─${C.bold}${titleSeg}${C.reset}${C.fgBrightCyan}${'─'.repeat(Math.max(1, boxW - 3 - titleW))}╮${C.reset}`;
  const botBorder = `${C.fgBrightCyan}╰${'─'.repeat(Math.max(1, boxW - 2))}╯${C.reset}`;

  const out = [...baseLines];
  const place = (rowIdx, content) => {
    if (rowIdx < 0 || rowIdx >= out.length) return;
    // Pad full terminal width so underlying background text on the right is cleared
    out[rowIdx] = padVisible(`${' '.repeat(leftCol)}${content}`, cols);
  };

  place(topRow, topBorder);
  place(topRow + 1, `${C.fgBrightCyan}│${C.reset}${' '.repeat(Math.max(0, boxW - 2))}${C.fgBrightCyan}│${C.reset}`);
  for (let i = 0; i < shown.length; i++) {
    const line = padVisible(shown[i], innerW);
    place(topRow + 2 + i, `${C.fgBrightCyan}│${C.reset} ${line} ${C.fgBrightCyan}│${C.reset}`);
  }
  place(topRow + 2 + shown.length, botBorder);
  return out;
}

/**
 * Pure frame renderer for the tmux-style terminal UI.
 */
export function renderTuiFrame(st, { cols = 100, rows = 30 } = {}) {
  const W = Math.max(32, cols);
  const H = Math.max(10, rows);

  // Row 0: tmux-style top window bar
  const running = st.runningProjects?.length
    ? st.runningProjects
    : st.swarm
      ? [{ name: st.swarm.swarmName, url: st.currentUrl, projectRoot: st.swarm.projectRoot }]
      : [];
  const winTabs = running
    .map((p, idx) => {
      const isCur = p.url === st.currentUrl || p.projectRoot === st.swarm?.projectRoot;
      return isCur ? `${C.bold}${C.fgBrightYellow}[${idx}:${p.name}*]${C.reset}${C.bgBar}${C.fgWhite}` : `${idx}:${p.name}`;
    })
    .join(' ');
  const leaderStr = st.swarm?.leaderMemberId ? `★@${st.swarm.leaderMemberId}` : 'Peers';
  const budgetStr = st.swarm ? `${st.swarm.autoDispatchesUsed}/${st.swarm.maxAutoDispatches}` : '0/0';
  const connStr = st.connected ? `${C.fgBrightGreen}●Live${C.reset}${C.bgBar}${C.fgWhite}` : `${C.fgBrightYellow}○Sync${C.reset}${C.bgBar}${C.fgWhite}`;
  const pauseTag = st.swarm?.paused ? ` ${C.fgBrightYellow}[PAUSED]${C.reset}${C.bgBar}${C.fgWhite}` : '';
  const topBar = `${C.bgBar}${C.fgWhite}${padVisible(
    ` 🐝 Swarm it │ ${winTabs} │ ${leaderStr} │ ${st.swarm?.approvalMode || 'safe'} │ ${budgetStr} │ ${connStr}${pauseTag}`,
    W
  )}${C.reset}`;

  // Split body height = H - 4 (top bar + divider + input + bottom hint bar)
  const bodyH = Math.max(4, H - 4);
  const leftW = Math.min(34, Math.max(14, Math.floor(W * 0.28)));
  const rightW = Math.max(16, W - leftW - 1);

  const leftLines = buildLeftPaneLines(st, leftW, bodyH);
  const rightLines = buildBoardPaneLines(st, rightW, bodyH);

  const frame = [topBar];
  for (let i = 0; i < bodyH; i++) {
    frame.push(padVisible(`${leftLines[i]}${C.fgGray}│${C.reset}${rightLines[i]}`, W));
  }

  // Divider row (doubles as tmux status flash message line!)
  if (st.flash) {
    const flashText = truncateVisible(` ${st.flash} `, Math.max(6, W - 4));
    const rest = Math.max(0, W - displayWidth(flashText) - 2);
    frame.push(padVisible(`${C.fgGray}──${C.fgBrightYellow}${flashText}${C.fgGray}${'─'.repeat(rest)}${C.reset}`, W));
  } else {
    frame.push(`${C.fgGray}${'─'.repeat(W)}${C.reset}`);
  }

  // Input row
  const promptPrefix = st.commandMode ? `${C.bold}${C.fgBrightYellow}:${C.reset} ` : `${C.bold}${C.fgBrightCyan}>${C.reset} `;
  const inputText = st.input || '';
  const maxInputW = Math.max(10, W - 3);
  const shownInput = tailVisible(inputText, maxInputW);
  frame.push(padVisible(`${promptPrefix}${shownInput}`, W));

  // Bottom tmux hint / prefix bar
  const bottomBar = st.prefixActive
    ? `${C.bgPrefix}${C.fgBlack}${C.bold}${padVisible(
        ' [PREFIX ^B]  ? Help  w Projects  n/p/0-9 Switch  c New  t Pane  a Approve  l Leader  o Web  : Cmd  d Detach ',
        W
      )}${C.reset}`
    : `${C.bgBar}${C.fgWhite}${padVisible(
        ' ^B ? Help │ ^B w Projects │ ^B n/p Switch │ ^B t Pane │ ^B a Approve │ ^B l Leader │ ^B o Web │ ^B d Detach ',
        W
      )}${C.reset}`;
  frame.push(bottomBar);

  // Overlays (tmux popup style)
  if (st.overlay === 'help') {
    const helpLines = [
      `${C.bold}${C.fgBrightYellow}tmux-Style Shortcuts (press Ctrl+B, then key):${C.reset}`,
      `  ${C.fgBrightCyan}^B ?${C.reset}        Toggle this help / 切换快捷键帮助`,
      `  ${C.fgBrightCyan}^B w${C.reset}        Project switcher / 切换或新建并行项目`,
      `  ${C.fgBrightCyan}^B n / p${C.reset}    Next / Prev project window (or ^B 0-9)`,
      `  ${C.fgBrightCyan}^B c${C.reset}        Create or launch a new project Swarm`,
      `  ${C.fgBrightCyan}^B t${C.reset}        Cycle left pane: Team / Tasks / Links / Mem`,
      `  ${C.fgBrightCyan}^B a${C.reset}        Open pending Approvals drawer / 处理审批`,
      `  ${C.fgBrightCyan}^B l${C.reset}        Cycle Leader (Codex / AGY / Peer mode)`,
      `  ${C.fgBrightCyan}^B o${C.reset}        Open current Swarm in Web browser`,
      `  ${C.fgBrightCyan}^B :${C.reset}        Enter command prompt (or type /cmd directly)`,
      `  ${C.fgBrightCyan}^B d${C.reset}        Detach TUI (Swarm Hub keeps running!)`,
      `  ${C.fgBrightCyan}PgUp / PgDn${C.reset} Scroll board history   ${C.fgBrightCyan}Tab${C.reset} Autocomplete @name /cmd`,
      '',
      `${C.bold}${C.fgBrightYellow}Slash Commands (type in bottom input bar):${C.reset}`,
      `  /lead <name|none>  /spawn <name> <codex|agy> <brief>  /fork <src> <new>`,
      `  /steer <name> <msg>  /model <name> <model> [effort]  /mem [note]`,
      `  /task <title>  /link <dir|name> [ro|rw]  /unlink <alias>`,
      `  /switch <project>  /new <dir> [preset]  /pause  /resume  /detach`,
      '',
      `${C.dim}Press Esc, q, or ? to close.${C.reset}`,
    ];
    return overlayBox(frame, W, H, 'Swarm it — Shortcuts & Commands (Ctrl+B ?)', helpLines);
  }

  if (st.overlay === 'projects') {
    const projLines = [
      `${C.dim}Use ↑/↓ + Enter to switch, c to create a new project, Esc to close:${C.reset}`,
      '',
    ];
    running.forEach((p, idx) => {
      const sel = idx === st.overlayIndex;
      const isCur = p.url === st.currentUrl || p.projectRoot === st.swarm?.projectRoot;
      const prefix = sel ? `${C.bgSel}${C.bold} ▶ ` : '   ';
      const suffix = sel ? C.reset : '';
      projLines.push(
        `${prefix}[${idx}] ${p.name}${isCur ? ' (current)' : ''}  ${p.url}  ${p.projectRoot}${suffix}`
      );
    });
    if (!running.length) {
      projLines.push(`  ${C.dim}(no other running projects)${C.reset}`);
    }
    return overlayBox(frame, W, H, 'Projects — Switch / Create (Ctrl+B w)', projLines);
  }

  if (st.overlay === 'approvals') {
    const pending = (st.pendingApprovals || []).filter((a) => a.status === 'pending');
    const appLines = [];
    if (!pending.length) {
      appLines.push(`  ${C.fgGreen}No pending approvals right now.${C.reset}`);
      appLines.push(`  ${C.dim}Press Esc to return.${C.reset}`);
    } else {
      const a = pending[0];
      appLines.push(`  ${C.bold}#${a.id} @${a.memberName}${C.reset} [${a.engine}] (${a.kind})`);
      appLines.push(`  ${a.title}`);
      if (a.detail?.command) {
        const cmdText = Array.isArray(a.detail.command) ? a.detail.command.join(' ') : a.detail.command;
        appLines.push(`  ${C.dim}$ ${cmdText}${C.reset}`);
      }
      appLines.push('');
      if (a.kind === 'user_input') {
        const qs = Array.isArray(a.detail?.questions) && a.detail.questions.length
          ? a.detail.questions
          : [{ id: 'q1', question: a.title || 'Agent question' }];
        const qIdx =
          st.approvalDraft?.approvalId === a.id
            ? Math.min(st.approvalDraft.qIdx || 0, qs.length - 1)
            : 0;
        const curQ = qs[qIdx];
        appLines.push(`  ${C.fgBrightCyan}Question ${qIdx + 1}/${qs.length}:${C.reset} ${curQ.question || curQ.id}`);
        appLines.push(`  ${C.fgBrightYellow}Type your reply in the bottom input and press Enter, or Esc to cancel.${C.reset}`);
      } else {
        appLines.push(
          `  ${C.fgBrightGreen}[a] Approve${C.reset}   ${C.fgBrightCyan}[s] Approve Session${C.reset}   ${C.fgRed}[d] Decline${C.reset}   ${C.dim}[Esc] Close${C.reset}`
        );
      }
    }
    return overlayBox(frame, W, H, 'Interactive Approvals (Ctrl+B a)', appLines);
  }

  return frame;
}

/**
 * Interactive tmux-style terminal console attached to a live Swarm it Hub.
 */
export async function runTui({ project = null, url = null } = {}) {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error('Interactive TUI requires a TTY terminal. Use CLI subcommands (`swarmit status`, `swarmit say`, etc.) in non-interactive shells.');
  }

  let initialUrl = url;
  if (!initialUrl) {
    try {
      const c = new SwarmClient({ project });
      initialUrl = c.url;
    } catch (err) {
      const running = listRunningProjects();
      if (running.length > 0 && !project) {
        initialUrl = running[0].url;
      } else {
        throw new Error(
          `${err.message}\nTip: run \`swarmit up -A\` to start & attach, or \`swarmit ls\` to list running projects.`
        );
      }
    }
  }

  const st = {
    currentUrl: initialUrl,
    connected: false,
    swarm: null,
    members: [],
    posts: [],
    tasks: [],
    pendingApprovals: [],
    linkedProjects: [],
    runningProjects: listRunningProjects(),
    sharedMemory: { content: '', rev: 1 },
    git: { isGitRepo: false, currentBranch: null },
    activities: {},
    sidePane: 'roster',
    scrollOffset: 0,
    input: '',
    history: [],
    historyIdx: -1,
    commandMode: false,
    prefixActive: false,
    overlay: null,
    overlayIndex: 0,
    approvalDraft: null,
    flash: '',
    lastEventId: 0,
  };

  let client = new SwarmClient({ url: initialUrl });
  let sseAbort = null;
  let flashTimer = null;
  let closed = false;

  const setFlash = (msg, ms = 3500) => {
    st.flash = msg;
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => {
      st.flash = '';
      paint();
    }, ms);
    paint();
  };

  const paint = () => {
    if (closed) return;
    const cols = process.stdout.columns || 100;
    const rows = process.stdout.rows || 30;
    const lines = renderTuiFrame(st, { cols, rows });
    const buf = `${ESC}[?25l${ESC}[H${lines.join('\r\n')}${ESC}[K`;
    // Position cursor on the input line
    const promptW = 2;
    const shownInput = tailVisible(st.input || '', Math.max(10, cols - 3));
    const inputW = displayWidth(shownInput);
    const cursorRow = rows - 1;
    const cursorCol = Math.min(cols, promptW + inputW + 1);
    process.stdout.write(`${buf}${ESC}[${cursorRow};${cursorCol}H${ESC}[?25h`);
  };

  const applyStateSnapshot = (data, fallbackUrl) => {
    st.currentUrl = data.url || fallbackUrl;
    st.lastEventId = Number(data.latestEventId || 0);
    st.swarm = data.swarm;
    st.members = data.members || [];
    st.posts = data.posts || [];
    st.tasks = data.tasks || [];
    st.pendingApprovals = data.pendingApprovals || [];
    st.linkedProjects = data.linkedProjects || [];
    st.runningProjects = data.runningProjects || listRunningProjects();
    st.sharedMemory = data.sharedMemory || { content: '', rev: 1 };
    st.git = data.git || st.git;
    paint();
  };

  const refreshState = async () => {
    const data = await client.getState();
    applyStateSnapshot(data, client.url);
  };

  const startSse = () => {
    if (sseAbort) sseAbort.abort();
    const ac = new AbortController();
    sseAbort = ac;
    const targetUrl = `${client.url}/api/events?since=${st.lastEventId || 0}`;

    (async () => {
      try {
        const res = await fetch(targetUrl, {
          headers: { Accept: 'text/event-stream' },
          signal: ac.signal,
        });
        if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
        st.connected = true;
        paint();

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let eventName = 'message';
        let eventId = null;
        let dataLines = [];

        const dispatchEvent = () => {
          if (!dataLines.length) return;
          const raw = dataLines.join('\n');
          if (eventId && Number(eventId) > st.lastEventId) st.lastEventId = Number(eventId);
          try {
            const payload = JSON.parse(raw);
            if (eventName === 'swarm.updated') st.swarm = payload;
            else if (eventName === 'member.added' || eventName === 'member.updated') {
              const idx = st.members.findIndex((m) => m.name === payload.name);
              if (idx === -1) st.members.push(payload);
              else st.members[idx] = payload;
              if (payload.status !== 'active') delete st.activities[payload.name];
            } else if (eventName === 'member.activity') {
              st.activities[payload.memberName] = payload.activity;
            } else if (eventName === 'post.created') {
              if (!st.posts.some((p) => p.id === payload.id)) st.posts.push(payload);
            } else if (eventName === 'task.updated') {
              const idx = st.tasks.findIndex((t) => t.id === payload.id);
              if (idx === -1) st.tasks.push(payload);
              else st.tasks[idx] = payload;
            } else if (eventName === 'approval.created' || eventName === 'approval.resolved') {
              const idx = st.pendingApprovals.findIndex((a) => a.id === payload.id);
              if (payload.status !== 'pending') {
                if (idx !== -1) st.pendingApprovals.splice(idx, 1);
              } else if (idx === -1) {
                st.pendingApprovals.push(payload);
              } else {
                st.pendingApprovals[idx] = payload;
              }
            } else if (eventName === 'links.updated') {
              st.linkedProjects = payload;
            } else if (eventName === 'memory.shared.updated') {
              client.readSharedMemory().then((m) => {
                st.sharedMemory = m;
                paint();
              }).catch(() => {});
            } else if (eventName === 'resync') {
              refreshState().catch(() => {});
            }
            paint();
          } catch {
            // Ignore non-JSON keepalive
          }
          eventName = 'message';
          eventId = null;
          dataLines = [];
        };

        while (!closed && !ac.signal.aborted) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let nl;
          while ((nl = buffer.indexOf('\n')) !== -1) {
            const line = buffer.slice(0, nl).replace(/\r$/, '');
            buffer = buffer.slice(nl + 1);
            if (!line) {
              dispatchEvent();
            } else if (line.startsWith('event:')) {
              eventName = line.slice(6).trim();
            } else if (line.startsWith('id:')) {
              eventId = line.slice(3).trim();
            } else if (line.startsWith('data:')) {
              dataLines.push(line.slice(5).trimStart());
            }
          }
        }
      } catch {
        // Reconnect below if still active
      } finally {
        if (!closed && sseAbort === ac) {
          st.connected = false;
          paint();
          setTimeout(() => {
            if (!closed && sseAbort === ac) startSse();
          }, 1500);
        }
      }
    })();
  };

  const switchToProject = async (target) => {
    if (!target?.url) return;
    // Fetch candidate state BEFORE mutating active client/stream so failed switches leave current project intact.
    const nextClient = new SwarmClient({ url: target.url });
    const data = await nextClient.getState();
    client = nextClient;
    st.activities = {};
    st.scrollOffset = 0;
    st.overlay = null;
    st.approvalDraft = null;
    applyStateSnapshot(data, target.url);
    startSse();
    setFlash(`Switched to ${st.swarm?.swarmName || target.name} (${target.url})`);
  };

  const cycleProject = async (delta) => {
    st.runningProjects = listRunningProjects();
    if (st.runningProjects.length < 2) {
      setFlash('Only 1 Swarm project running. Press ^B c to launch another.');
      return;
    }
    const idx = st.runningProjects.findIndex((p) => p.url === st.currentUrl);
    const nextIdx = ((idx === -1 ? 0 : idx) + delta + st.runningProjects.length) % st.runningProjects.length;
    await switchToProject(st.runningProjects[nextIdx]);
  };

  const cycleLeader = async () => {
    const alive = (st.members || []).filter((m) => m.status !== 'killed');
    const options = [null, ...alive.map((m) => m.name)];
    const cur = st.swarm?.leaderMemberId || null;
    const next = options[(options.indexOf(cur) + 1) % options.length];
    await client.updateSwarm({ leaderMemberId: next });
    setFlash(next ? `Leader -> @${next}` : 'Leader -> Peer Mode (Leaderless)');
  };

  let resolveRun;
  const donePromise = new Promise((resolve) => {
    resolveRun = resolve;
  });

  const cleanupAndExit = (msg = '') => {
    if (closed) return;
    closed = true;
    clearTimeout(flashTimer);
    if (sseAbort) sseAbort.abort();
    process.stdin.off('data', onData);
    process.stdout.off('resize', paint);
    if (process.stdin.isTTY) process.stdin.setRawMode(false);
    process.stdin.pause();
    process.stdout.write(`${ESC}[?25h${ESC}[?1049l`);
    if (msg) console.log(msg);
    resolveRun();
  };

  const executeSlashCommand = async (rawCmd) => {
    const clean = rawCmd.replace(/^[:/]/, '').trim();
    if (!clean) return;
    const parts = clean.split(/\s+/);
    const cmd = parts[0].toLowerCase();
    const rest = parts.slice(1);

    if (cmd === 'q' || cmd === 'quit' || cmd === 'detach' || cmd === 'exit') {
      cleanupAndExit(`Detached from ${st.swarm?.swarmName || 'Swarm'} (${st.currentUrl}). Hub is still running.`);
      return;
    }
    if (cmd === 'help' || cmd === '?') {
      st.overlay = 'help';
      paint();
      return;
    }
    if (cmd === 'clear') {
      st.scrollOffset = 0;
      paint();
      return;
    }
    if (cmd === 'open') {
      openBrowserUrl(st.currentUrl);
      setFlash(`Opened ${st.currentUrl} in browser`);
      return;
    }
    if (cmd === 'pause') {
      await client.updateSwarm({ paused: true });
      setFlash('Swarm paused.');
      return;
    }
    if (cmd === 'resume') {
      await client.updateSwarm({ paused: false, resetBudget: true });
      setFlash('Swarm resumed & budget reset.');
      return;
    }
    if (cmd === 'view' || cmd === 'pane') {
      const target = rest[0]?.toLowerCase();
      if (SIDE_PANES.includes(target)) st.sidePane = target;
      else st.sidePane = SIDE_PANES[(SIDE_PANES.indexOf(st.sidePane) + 1) % SIDE_PANES.length];
      paint();
      return;
    }
    if (cmd === 'lead' || cmd === 'leader') {
      if (!rest[0]) {
        await cycleLeader();
        return;
      }
      const val = rest[0].toLowerCase();
      const target = val === 'none' || val === 'null' || val === 'peer' ? null : val.replace(/^@/, '');
      await client.updateSwarm({ leaderMemberId: target });
      setFlash(target ? `Leader -> @${target}` : 'Leader -> Peer Mode');
      return;
    }
    if (cmd === 'switch' || cmd === 'sw') {
      st.runningProjects = listRunningProjects();
      if (!rest[0]) {
        st.overlay = 'projects';
        st.overlayIndex = Math.max(0, st.runningProjects.findIndex((p) => p.url === st.currentUrl));
        paint();
        return;
      }
      const found = findRunningProject(rest.join(' '));
      if (!found) throw new Error(`Running project "${rest.join(' ')}" not found.`);
      await switchToProject(found);
      return;
    }
    if (cmd === 'new' || cmd === 'up') {
      const dir = rest[0];
      if (!dir) throw new Error('Usage: /new <dir> [codex|agy|peers|empty]');
      const preset = rest[1] || 'codex';
      setFlash(`Launching Swarm for ${dir}...`, 8000);
      const res = await client.spawnProject({ projectPath: dir, createDir: true, preset });
      st.runningProjects = res.projects || listRunningProjects();
      await switchToProject(res.project);
      return;
    }
    if (cmd === 'spawn') {
      const [name, engine, ...briefParts] = rest;
      if (!name || !engine) throw new Error('Usage: /spawn <name> <codex|agy> <brief>');
      const res = await client.addMember({
        name,
        engine,
        brief: briefParts.join(' ') || `Collaborate as @${name}`,
        wakeImmediately: true,
      });
      setFlash(`Spawned @${res.member.name} [${res.member.engine}]`);
      return;
    }
    if (cmd === 'fork') {
      const [src, dst, ...briefParts] = rest;
      if (!src || !dst) throw new Error('Usage: /fork <source> <new-name> [brief]');
      const res = await client.forkMember(src, {
        name: dst,
        brief: briefParts.join(' ') || undefined,
        wakeImmediately: true,
      });
      setFlash(`Forked @${src} -> @${res.member.name}`);
      return;
    }
    if (cmd === 'steer') {
      const [target, ...textParts] = rest;
      if (!target || !textParts.length) throw new Error('Usage: /steer <member> <guidance>');
      await client.steerMember(target, textParts.join(' '));
      setFlash(`Steered @${target}`);
      return;
    }
    if (cmd === 'model') {
      const [target, model, effort] = rest;
      if (!target || !model) throw new Error('Usage: /model <member> <model-id> [effort]');
      const res = await client.updateMember(target, { model, effort });
      setFlash(`Switched @${res.member.name} -> ${res.member.model}`);
      return;
    }
    if (cmd === 'mem') {
      const note = rest.join(' ').trim();
      if (!note) {
        st.sidePane = 'shared';
        paint();
        return;
      }
      const res = await client.writeSharedMemory({ mode: 'append', content: note });
      st.sharedMemory = res;
      setFlash(`Appended shared memory (rev ${res.rev})`);
      return;
    }
    if (cmd === 'task') {
      const title = rest.join(' ').trim();
      if (!title) {
        st.sidePane = 'tasks';
        paint();
        return;
      }
      const res = await client.createTask({ title });
      setFlash(`Created task #${res.task.id}: ${res.task.title}`);
      return;
    }
    if (cmd === 'link') {
      const target = rest[0];
      if (!target) {
        st.sidePane = 'links';
        paint();
        return;
      }
      const mode = rest[1] === 'rw' || rest[1] === '--rw' ? 'rw' : 'ro';
      const live = findRunningProject(target);
      const res = await client.linkProject({
        projectPath: live ? live.projectRoot : target,
        alias: live ? live.name : null,
        mode,
      });
      setFlash(`Linked ${res.link.alias} [${res.link.mode.toUpperCase()}]`);
      return;
    }
    if (cmd === 'unlink') {
      if (!rest[0]) throw new Error('Usage: /unlink <alias>');
      await client.unlinkProject(rest[0]);
      setFlash(`Unlinked ${rest[0]}`);
      return;
    }

    throw new Error(`Unknown command "/${cmd}". Press ^B ? for help.`);
  };

  const submitInput = async () => {
    const raw = st.input.trim();
    st.input = '';
    const wasCmdMode = st.commandMode;
    st.commandMode = false;

    if (!raw) {
      paint();
      return;
    }

    // If approvals overlay is open on a user_input question, collect answers across all questions!
    if (st.overlay === 'approvals') {
      const pending = (st.pendingApprovals || []).filter((a) => a.status === 'pending');
      const a = pending[0];
      if (a && a.kind === 'user_input') {
        const qs =
          Array.isArray(a.detail?.questions) && a.detail.questions.length
            ? a.detail.questions
            : [{ id: 'q1', question: a.title || 'Agent question' }];
        if (!st.approvalDraft || st.approvalDraft.approvalId !== a.id) {
          st.approvalDraft = { approvalId: a.id, qIdx: 0, answers: {} };
        }
        const curQ = qs[st.approvalDraft.qIdx] || qs[0];
        const qid = curQ.id || `q${st.approvalDraft.qIdx + 1}`;
        st.approvalDraft.answers[qid] = raw;

        if (st.approvalDraft.qIdx + 1 < qs.length) {
          st.approvalDraft.qIdx += 1;
          setFlash(`Recorded answer ${st.approvalDraft.qIdx}/${qs.length}; enter next reply.`);
          return;
        }

        try {
          const allAnswers = { ...st.approvalDraft.answers };
          const firstVal = Object.values(allAnswers)[0] || raw;
          await client.resolveApproval(a.id, { decision: 'accept', answers: allAnswers, text: firstVal });
          st.approvalDraft = null;
          setFlash(`Replied to approval #${a.id}`);
          if (pending.length <= 1) st.overlay = null;
        } catch (err) {
          st.input = raw;
          setFlash(`Error: ${err.message}`, 5000);
        }
        return;
      }
    }

    st.history.push(raw);
    if (st.history.length > 50) st.history.shift();
    st.historyIdx = -1;

    try {
      if (wasCmdMode || raw.startsWith('/')) {
        await executeSlashCommand(raw);
      } else {
        const res = await client.postBoard({ body: raw });
        st.scrollOffset = 0;
        const woke = res.wokeMembers?.length ? ` -> woke ${res.wokeMembers.map((m) => `@${m}`).join(', ')}` : '';
        setFlash(`Posted #${res.post.id}${woke}`);
      }
    } catch (err) {
      setFlash(`Error: ${err.message}`, 5000);
    }
  };

  const handleTabComplete = () => {
    const m = /(^|\s)([@/][a-zA-Z0-9_-]*)$/.exec(st.input);
    if (!m) return;
    const token = m[2];
    const candidates = token.startsWith('@')
      ? ['@all', ...(st.members || []).filter((x) => x.status !== 'killed').map((x) => `@${x.name}`)]
      : TUI_COMMANDS;
    const matches = candidates.filter((c) => c.toLowerCase().startsWith(token.toLowerCase()));
    if (matches.length === 1) {
      st.input = `${st.input.slice(0, st.input.length - token.length)}${matches[0]} `;
      paint();
    } else if (matches.length > 1) {
      setFlash(matches.slice(0, 6).join('  '), 2500);
    }
  };

  const handlePrefixKey = async (ch) => {
    st.prefixActive = false;
    if (ch === 'd' || ch === 'D') {
      cleanupAndExit(`Detached from ${st.swarm?.swarmName || 'Swarm'} (${st.currentUrl}). Hub is still running.`);
      return;
    }
    if (ch === '?') {
      st.overlay = st.overlay === 'help' ? null : 'help';
      paint();
      return;
    }
    if (ch === 'w' || ch === 'W') {
      st.runningProjects = listRunningProjects();
      st.overlay = st.overlay === 'projects' ? null : 'projects';
      st.overlayIndex = Math.max(0, st.runningProjects.findIndex((p) => p.url === st.currentUrl));
      paint();
      return;
    }
    if (ch === 'a' || ch === 'A') {
      st.overlay = st.overlay === 'approvals' ? null : 'approvals';
      paint();
      return;
    }
    if (ch === 't' || ch === 'T') {
      st.sidePane = SIDE_PANES[(SIDE_PANES.indexOf(st.sidePane) + 1) % SIDE_PANES.length];
      paint();
      return;
    }
    if (ch === 'n' || ch === 'N') {
      await cycleProject(1).catch((err) => setFlash(`Error: ${err.message}`));
      return;
    }
    if (ch === 'p' || ch === 'P') {
      await cycleProject(-1).catch((err) => setFlash(`Error: ${err.message}`));
      return;
    }
    if (/^[0-9]$/.test(ch)) {
      st.runningProjects = listRunningProjects();
      const target = st.runningProjects[Number(ch)];
      if (target) await switchToProject(target).catch((err) => setFlash(`Error: ${err.message}`));
      else setFlash(`No project at window [${ch}]`);
      return;
    }
    if (ch === 'c' || ch === 'C') {
      st.overlay = null;
      st.commandMode = false;
      st.input = '/new ';
      setFlash('Type directory path and press Enter (e.g. /new ~/code/my-app codex)');
      return;
    }
    if (ch === 'l' || ch === 'L') {
      await cycleLeader().catch((err) => setFlash(`Error: ${err.message}`));
      return;
    }
    if (ch === 'o' || ch === 'O') {
      openBrowserUrl(st.currentUrl);
      setFlash(`Opened ${st.currentUrl} in browser`);
      return;
    }
    if (ch === ':') {
      st.overlay = null;
      st.commandMode = true;
      st.input = '';
      paint();
      return;
    }
    paint();
  };

  const onData = (buf) => {
    handleData(buf).catch((err) => {
      setFlash(`Error: ${err?.message || String(err)}`, 5000);
    });
  };

  const handleData = async (buf) => {
    const str = buf.toString('utf8');

    // Ctrl+C -> clear current input, or detach cleanly if input is empty
    if (str === '\x03') {
      if (st.overlay) {
        st.overlay = null;
        paint();
        return;
      }
      if (st.input) {
        st.input = '';
        st.commandMode = false;
        paint();
        return;
      }
      cleanupAndExit(`Detached from ${st.swarm?.swarmName || 'Swarm'} (${st.currentUrl}). Hub is still running.`);
      return;
    }

    // Prefix Ctrl+B (\x02)
    if (str === '\x02') {
      st.prefixActive = !st.prefixActive;
      paint();
      return;
    }

    if (st.prefixActive) {
      await handlePrefixKey(str[0] || '');
      return;
    }

    // Overlay navigation
    if (st.overlay === 'help') {
      if (str === ESC || str === 'q' || str === '?' || str === '\r' || str === '\n') {
        st.overlay = null;
        paint();
      }
      return;
    }

    if (st.overlay === 'projects') {
      if (str === ESC || str === 'q') {
        st.overlay = null;
        paint();
        return;
      }
      if (str === 'c' || str === 'C') {
        st.overlay = null;
        st.input = '/new ';
        setFlash('Type directory path and press Enter (e.g. /new ~/code/my-app codex)');
        return;
      }
      if (str === `${ESC}[A` || str === 'k') {
        st.overlayIndex = Math.max(0, st.overlayIndex - 1);
        paint();
        return;
      }
      if (str === `${ESC}[B` || str === 'j') {
        st.overlayIndex = Math.min(Math.max(0, st.runningProjects.length - 1), st.overlayIndex + 1);
        paint();
        return;
      }
      if (str === '\r' || str === '\n') {
        const target = st.runningProjects[st.overlayIndex];
        if (target) await switchToProject(target).catch((err) => setFlash(`Error: ${err.message}`));
        return;
      }
      return;
    }

    if (st.overlay === 'approvals') {
      if (str === ESC) {
        st.overlay = null;
        paint();
        return;
      }
      const pending = (st.pendingApprovals || []).filter((a) => a.status === 'pending');
      const a = pending[0];
      if (!a) {
        st.overlay = null;
        paint();
        return;
      }
      if (a.kind !== 'user_input') {
        const decision =
          str === 'a' || str === 'A'
            ? 'accept'
            : str === 's' || str === 'S'
              ? 'acceptForSession'
              : str === 'd' || str === 'D'
                ? 'decline'
                : null;
        if (decision) {
          try {
            await client.resolveApproval(a.id, { decision });
            setFlash(`Approval #${a.id} -> ${decision}`);
            if (pending.length <= 1) st.overlay = null;
          } catch (err) {
            setFlash(`Error: ${err.message}`);
          }
        }
        return;
      }
      // For user_input approvals, fall through to regular text input!
    }

    // PageUp / PageDown scrolling
    if (str === `${ESC}[5~`) {
      st.scrollOffset += 8;
      paint();
      return;
    }
    if (str === `${ESC}[6~`) {
      st.scrollOffset = Math.max(0, st.scrollOffset - 8);
      paint();
      return;
    }

    // Up / Down input history
    if (str === `${ESC}[A`) {
      if (st.history.length) {
        st.historyIdx = st.historyIdx === -1 ? st.history.length - 1 : Math.max(0, st.historyIdx - 1);
        st.input = st.history[st.historyIdx] || '';
        paint();
      }
      return;
    }
    if (str === `${ESC}[B`) {
      if (st.historyIdx !== -1) {
        st.historyIdx++;
        if (st.historyIdx >= st.history.length) {
          st.historyIdx = -1;
          st.input = '';
        } else {
          st.input = st.history[st.historyIdx] || '';
        }
        paint();
      }
      return;
    }

    if (str === ESC) {
      st.commandMode = false;
      paint();
      return;
    }

    if (str === '\t') {
      handleTabComplete();
      return;
    }

    if (str === '\r' || str === '\n') {
      await submitInput();
      return;
    }

    if (str === '\x7f' || str === '\b') {
      const chars = [...st.input];
      chars.pop();
      st.input = chars.join('');
      paint();
      return;
    }

    if (str === '\x15') {
      // Ctrl+U clear line
      st.input = '';
      paint();
      return;
    }

    if (str === '\x17') {
      // Ctrl+W delete last word
      st.input = st.input.replace(/\S+\s*$/, '');
      paint();
      return;
    }

    // Ignore other control/escape sequences; append printable UTF-8 (incl. Chinese IME!)
    if (!str.startsWith(ESC) && !/^[\x00-\x1f]+$/.test(str)) {
      st.input += str.replace(/[\r\n]/g, ' ');
      paint();
    }
  };

  // Enter alternate screen & raw mode
  process.stdout.write(`${ESC}[?1049h${ESC}[2J${ESC}[H`);
  process.stdin.setRawMode(true);
  process.stdin.resume();
  process.stdin.on('data', onData);
  process.stdout.on('resize', paint);

  const onSig = () => cleanupAndExit();
  process.once('SIGTERM', onSig);
  process.once('SIGINT', onSig);

  try {
    await refreshState();
    startSse();
    await donePromise;
  } finally {
    process.off('SIGTERM', onSig);
    process.off('SIGINT', onSig);
    cleanupAndExit();
  }
}
