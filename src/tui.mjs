import { execFile } from 'node:child_process';
import { SwarmClient } from './client.mjs';
import { discoverImportableProjects } from './importer.mjs';
import { findRunningProject, listRunningProjects } from './registry.mjs';

const ESC = '\x1b';
const ANSI_RE = /\x1b\[[0-9;]*[A-Za-z]/g;

const C = {
  reset: `${ESC}[0m`,
  bold: `${ESC}[1m`,
  dim: `${ESC}[2m`,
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
  bgActivePane: `${ESC}[48;5;25m`,
  bgInactivePane: `${ESC}[48;5;237m`,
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
  const width = Math.max(6, maxWidth);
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
  '/split',
  '/vsplit',
  '/hsplit',
  '/close',
  '/zoom',
  '/layout',
  '/switch',
  '/new',
  '/import',
  '/lead',
  '/spawn',
  '/fork',
  '/rollover',
  '/rename',
  '/role',
  '/remove',
  '/steer',
  '/model',
  '/compact',
  '/blind',
  '/reveal',
  '/critique',
  '/config',
  '/mem',
  '/charter',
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

const SIDE_PANES = ['roster', 'tasks', 'notices', 'shared'];
const LAYOUT_ORDER = ['even-h', 'even-v', 'tiled'];

function isTuiSystemPost(p) {
  return Boolean(p && (p.authorEngine === 'system' || p.kind === 'system' || p.kind === 'brief'));
}

function createEmptyPane(url) {
  return {
    currentUrl: url,
    connected: false,
    swarm: null,
    members: [],
    posts: [],
    tasks: [],
    pendingApprovals: [],
    linkedProjects: [],
    sharedMemory: { content: '', rev: 1 },
    git: { isGitRepo: false, currentBranch: null },
    activities: {},
    sidePane: 'roster',
    scrollOffset: 0,
    lastEventId: 0,
  };
}

function normalizeStateForRender(st) {
  // Backwards-compatible support for single-pane state objects in unit tests
  if (Array.isArray(st.panes) && st.panes.length > 0) {
    return st;
  }
  return {
    ...st,
    panes: [st],
    focusedIdx: 0,
    layout: 'even-h',
    zoomed: false,
  };
}

function buildLeftPaneLines(pane, width, height) {
  const lines = [];
  const tabs = [
    ['roster', '1:Team'],
    ['tasks', '2:Quests'],
    ['notices', '3:Notices'],
    ['shared', '4:Mem'],
  ];
  const tabStr = tabs
    .map(([id, label]) =>
      pane.sidePane === id ? `${C.bold}${C.fgBrightCyan}[${label}]${C.reset}` : `${C.dim}${label}${C.reset}`
    )
    .join(' ');
  lines.push(padVisible(` ${tabStr}`, width));
  lines.push(`${C.fgGray}${'─'.repeat(width)}${C.reset}`);

  const bodyH = Math.max(1, height - 2);
  const content = [];

  if (pane.sidePane === 'roster') {
    const alive = (pane.members || []).filter((m) => m.status !== 'killed');
    const leader = pane.swarm?.leaderMemberId || null;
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
        const act = pane.activities?.[m.name] || m.currentActivity;
        const ctx = pane.contextUsages?.[m.name];
        const ctxSuffix = ctx?.pct != null ? ` · ctx ${ctx.pct}%` : '';
        if (m.status === 'active' && act) {
          content.push(`   ${C.fgGreen}⚡ ${act}${C.reset}`);
        } else {
          content.push(`   ${C.dim}${m.model} · ${m.totalTurns}t${m.readonly ? ' · ro' : ''}${ctxSuffix}${C.reset}`);
        }
      }
    }
    const openTasks = (pane.tasks || []).filter((t) => t.status !== 'done').length;
    const pendingApps = (pane.pendingApprovals || []).filter((a) => a.status === 'pending').length;
    const cross = pane.swarm?.crossProjectAccess || 'off';
    content.push('');
    content.push(`${C.fgGray} ───────────────${C.reset}`);
    content.push(
      ` ${C.dim}Quests:${C.reset} ${openTasks}  ${C.dim}Cross:${C.reset} ${cross}`
    );
    if (pendingApps > 0) {
      content.push(` ${C.fgBrightYellow}⚠ Approvals: ${pendingApps} (^B a)${C.reset}`);
    }
  } else if (pane.sidePane === 'tasks') {
    if (!pane.tasks?.length) {
      content.push(`${C.dim} (no quests yet)${C.reset}`);
      content.push(`${C.dim} /task Add something${C.reset}`);
    } else {
      for (const tsk of pane.tasks) {
        const icon =
          tsk.status === 'done'
            ? `${C.fgGreen}✓${C.reset}`
            : tsk.status === 'in_review'
              ? `${C.fgBrightYellow}?${C.reset}`
              : tsk.status === 'in_progress'
                ? `${C.fgCyan}▶${C.reset}`
                : tsk.status === 'blocked'
                  ? `${C.fgRed}!${C.reset}`
                  : `${C.fgGray}○${C.reset}`;
        const assignees = Array.isArray(tsk.assignees) && tsk.assignees.length
          ? tsk.assignees
          : tsk.owner
            ? [tsk.owner]
            : [];
        const who = assignees.length
          ? ` ${C.dim}${assignees.map((a) => (a === 'human' ? 'you' : `@${a}`)).join(',')}${C.reset}`
          : '';
        content.push(` ${icon} #${tsk.id} ${tsk.title}${who}`);
        if (Array.isArray(tsk.reviewers) && tsk.reviewers.length) {
          const approvals = tsk.approvals && typeof tsk.approvals === 'object' ? tsk.approvals : {};
          const revStr = tsk.reviewers
            .map((r) => {
              const dec = approvals[r]?.decision;
              const mark = dec === 'approve' ? '✓' : dec === 'reject' ? '↩' : '⏳';
              return `${r === 'human' ? 'you' : `@${r}`}${mark}`;
            })
            .join(' ');
          content.push(`   ${C.dim}rev: ${revStr}${C.reset}`);
        }
      }
    }
  } else if (pane.sidePane === 'notices') {
    const notices = (pane.posts || []).filter(isTuiSystemPost).slice(-40).reverse();
    if (!notices.length) {
      content.push(`${C.dim} (no system notices)${C.reset}`);
    } else {
      for (const n of notices) {
        const tag = n.topic ? `[${n.topic}]` : '[sys]';
        const color = n.topic === 'error' ? C.fgRed : C.fgGray;
        content.push(` ${color}${tag}${C.reset} ${C.dim}${fmtShortTime(n.createdAt)}${C.reset}`);
        for (const ln of wrapPlainText(n.body || '', Math.max(8, width - 3)).slice(0, 2)) {
          content.push(`  ${ln}`);
        }
      }
    }
  } else if (pane.sidePane === 'links') {
    if (!pane.linkedProjects?.length) {
      content.push(`${C.dim} (no linked projects)${C.reset}`);
      content.push(`${C.dim} /link <dir|name> rw${C.reset}`);
    } else {
      for (const l of pane.linkedProjects) {
        const badge = l.mode === 'rw' ? `${C.fgBrightYellow}[RW]${C.reset}` : `${C.fgBrightCyan}[RO]${C.reset}`;
        content.push(` ${badge} ${C.bold}${l.alias}${C.reset}`);
        content.push(`   ${C.dim}${l.path}${C.reset}`);
      }
    }
  } else if (pane.sidePane === 'shared') {
    const raw = pane.sharedMemory?.content || '(empty)';
    content.push(` ${C.dim}rev ${pane.sharedMemory?.rev ?? 1}${C.reset}`);
    for (const ln of wrapPlainText(raw, Math.max(8, width - 2))) {
      content.push(` ${ln}`);
    }
  }

  for (let i = 0; i < bodyH; i++) {
    lines.push(padVisible(content[i] || '', width));
  }
  return lines;
}

function buildBoardPaneLines(pane, width, height, { compactHeader = false, paneLabel = '', focused = false } = {}) {
  const lines = [];
  const posts = (pane.posts || []).filter((p) => !isTuiSystemPost(p));
  const scrollHint = pane.scrollOffset > 0 ? ` ${C.fgBrightYellow}[↑+${pane.scrollOffset}]${C.reset}` : '';

  if (compactHeader) {
    const bg = focused ? C.bgActivePane : C.bgInactivePane;
    const fg = focused ? `${C.bold}${C.fgWhite}` : C.fgWhite;
    const leader = pane.swarm?.leaderMemberId ? `★@${pane.swarm.leaderMemberId}` : 'None';
    const alive = (pane.members || []).filter((m) => m.status !== 'killed');
    const conn = pane.connected ? `${C.fgBrightGreen}●${C.reset}${bg}${fg}` : `${C.fgYellow}○${C.reset}${bg}${fg}`;
    lines.push(
      `${bg}${fg}${padVisible(
        ` ${focused ? '▶' : ' '} ${paneLabel} ${conn} ${leader} · ${alive.length}m · ${posts.length}p${scrollHint}`,
        width
      )}${C.reset}`
    );
    // Compact single-line roster strip
    const rosterSummary = alive.length
      ? alive
          .map((m) => {
            const dot = m.status === 'active' ? `${C.fgBrightGreen}●` : m.status === 'paused' ? `${C.fgYellow}⏸` : `${C.fgGray}○`;
            return `${dot}${engineColor(m.engine)}@${m.name}${C.reset}`;
          })
          .join(' ')
      : `${C.dim}(empty roster)${C.reset}`;
    lines.push(padVisible(` ${rosterSummary}`, width));
  } else {
    const gitStr = pane.git?.isGitRepo ? `${C.dim}git:${pane.git.currentBranch || 'HEAD'}${C.reset}` : '';
    lines.push(
      padVisible(` ${C.bold}COUNCIL BOARD${C.reset} ${C.dim}(${posts.length} posts)${C.reset} ${gitStr}${scrollHint}`, width)
    );
    lines.push(`${C.fgGray}${'─'.repeat(width)}${C.reset}`);
  }

  const activeMembers = (pane.members || []).filter((m) => m.status === 'active');
  const floorQ = pane.swarm?.floorQueue?.current ? pane.swarm.floorQueue : null;
  const pendingApps = (pane.pendingApprovals || []).filter((a) => a.status === 'pending');
  const reserveFooter = (activeMembers.length || floorQ ? 1 : 0) + (pendingApps.length ? 1 : 0);
  const feedH = Math.max(1, height - 2 - reserveFooter);

  const feedLines = [];
  if (!posts.length) {
    const leader = pane.swarm?.leaderMemberId;
    feedLines.push('');
    feedLines.push(`  ${C.bold}${C.fgBrightCyan}Ready to Swarm${C.reset}`);
    feedLines.push(
      leader
        ? `  ${C.dim}Auto-routes to Leader @${leader}, or @mention teammates.${C.reset}`
        : `  ${C.dim}Ordered turns across ready members (@member to target). ^B ? for help.${C.reset}`
    );
  } else {
    for (const p of posts) {
      const ec = engineColor(p.authorEngine);
      const mentions = (p.mentions || []).length
        ? ` ${C.fgGray}→${C.reset} ${C.fgMagenta}${p.mentions.map((m) => `@${m}`).join(' ')}${C.reset}`
        : '';
      const chBadge = p.taskId != null
        ? ` ${C.fgCyan}[Q#${p.taskId}]${C.reset}`
        : p.meta?.blind
          ? ` ${C.fgMagenta}[Blind#${p.meta.blind.roundId}]${C.reset}`
          : p.visibility === 'only'
            ? ` ${C.fgYellow}[DM]${C.reset}`
            : '';
      const time = fmtShortTime(p.createdAt);
      feedLines.push(
        ` ${C.fgGray}#${p.id}${C.reset} ${C.bold}${ec}@${p.author}${C.reset} ${C.dim}[${p.authorEngine}]${C.reset}${mentions}${chBadge} ${C.fgGray}${time}${C.reset}`
      );
      for (const wrapped of wrapPlainText(p.body || '', Math.max(10, width - 4))) {
        feedLines.push(`   ${wrapped}`);
      }
      if (Array.isArray(p.attachments) && p.attachments.length) {
        const names = p.attachments.map((a) => `[${a.name}]`).join(' ');
        feedLines.push(`   ${C.dim}${names}${C.reset}`);
      }
      feedLines.push('');
    }
  }

  // Live streaming response preview(s)
  const liveStreams = Object.values(pane.liveStreams || {}).filter((s) => s && !s.done && (s.text || s.tool));
  for (const s of liveStreams) {
    const ec = engineColor(s.engine);
    const toolSuffix = s.tool ? ` ${C.dim}(${s.tool})${C.reset}` : '';
    feedLines.push(` ${C.fgBrightGreen}●${C.reset} ${C.bold}${ec}@${s.memberName}${C.reset}${toolSuffix}`);
    if (s.text) {
      const tail = s.text.length > 600 ? `…${s.text.slice(-600)}` : s.text;
      for (const wrapped of wrapPlainText(tail, Math.max(10, width - 4))) {
        feedLines.push(`   ${wrapped}`);
      }
    }
    feedLines.push('');
  }

  const maxScroll = Math.max(0, feedLines.length - feedH);
  const clampedScroll = Math.min(pane.scrollOffset || 0, maxScroll);
  const endIdx = feedLines.length - clampedScroll;
  const startIdx = Math.max(0, endIdx - feedH);
  const visible = feedLines.slice(startIdx, endIdx);

  for (let i = 0; i < feedH; i++) {
    lines.push(padVisible(visible[i] || '', width));
  }

  if (activeMembers.length || floorQ) {
    const floorSuffix =
      floorQ && Array.isArray(floorQ.remaining) && floorQ.remaining.length
        ? ` │ next: ${floorQ.remaining.map((n) => `@${n}`).join('→')}`
        : '';
    const summary = activeMembers.length
      ? activeMembers
          .map((m) => `@${m.name}: ${pane.activities?.[m.name] || m.currentActivity || 'working...'}`)
          .join(' │ ')
      : `@${floorQ.current} speaking`;
    lines.push(padVisible(`${C.bgSubtle}${C.fgBrightGreen} ⚡ ${summary}${floorSuffix}${C.reset}`, width));
  }

  if (pendingApps.length) {
    const a = pendingApps[0];
    lines.push(
      padVisible(
        `${C.bgAlert}${C.fgBrightYellow} ⚠ Approval #${a.id} (@${a.memberName}): ${a.title} — ^B a${C.reset}`,
        width
      )
    );
  }

  return lines;
}

function renderSplitPanesBody(panes, focusedIdx, layout, width, height) {
  const effectiveLayout =
    panes.length >= 3 ? 'tiled' : layout === 'even-v' ? 'even-v' : 'even-h';

  const renderTile = (idx, w, h) => {
    const p = panes[idx];
    const name = p.swarm?.swarmName || p.currentUrl;
    return buildBoardPaneLines(p, w, h, {
      compactHeader: true,
      paneLabel: `[${idx}:${name}]`,
      focused: idx === focusedIdx,
    });
  };

  if (effectiveLayout === 'even-h' && panes.length === 2) {
    const leftW = Math.floor((width - 1) / 2);
    const rightW = width - 1 - leftW;
    const L = renderTile(0, leftW, height);
    const R = renderTile(1, rightW, height);
    const divColor = focusedIdx === 0 || focusedIdx === 1 ? C.fgCyan : C.fgGray;
    const rows = [];
    for (let i = 0; i < height; i++) {
      rows.push(padVisible(`${L[i]}${divColor}│${C.reset}${R[i]}`, width));
    }
    return rows;
  }

  if (effectiveLayout === 'even-v' && panes.length === 2) {
    const topH = Math.floor((height - 1) / 2);
    const botH = height - 1 - topH;
    const T = renderTile(0, width, topH);
    const B = renderTile(1, width, botH);
    return [...T, `${C.fgCyan}${'─'.repeat(width)}${C.reset}`, ...B];
  }

  // Tiled 2x2 grid for 3 or 4 panes
  const topH = Math.floor((height - 1) / 2);
  const botH = height - 1 - topH;
  const leftW = Math.floor((width - 1) / 2);
  const rightW = width - 1 - leftW;

  const TL = renderTile(0, leftW, topH);
  const TR = renderTile(1, rightW, topH);
  const topRows = [];
  for (let i = 0; i < topH; i++) {
    topRows.push(padVisible(`${TL[i]}${C.fgCyan}│${C.reset}${TR[i]}`, width));
  }

  if (panes.length === 3) {
    const B = renderTile(2, width, botH);
    const mid = `${C.fgCyan}${'─'.repeat(leftW)}┴${'─'.repeat(rightW)}${C.reset}`;
    return [...topRows, mid, ...B];
  }

  const BL = renderTile(2, leftW, botH);
  const BR = renderTile(3, rightW, botH);
  const botRows = [];
  for (let i = 0; i < botH; i++) {
    botRows.push(padVisible(`${BL[i]}${C.fgCyan}│${C.reset}${BR[i]}`, width));
  }
  const mid = `${C.fgCyan}${'─'.repeat(leftW)}┼${'─'.repeat(rightW)}${C.reset}`;
  return [...topRows, mid, ...botRows];
}

function overlayBox(baseLines, cols, rows, title, bodyLines) {
  const boxW = Math.min(Math.max(20, cols - 2), Math.max(46, Math.floor(cols * 0.76)));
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
 * Pure frame renderer for single-pane and tmux-style multi-pane TUI layouts.
 */
export function renderTuiFrame(rawSt, { cols = 100, rows = 30 } = {}) {
  const st = normalizeStateForRender(rawSt);
  const W = Math.max(32, cols);
  const H = Math.max(10, rows);
  const focusedPane = st.panes[st.focusedIdx] || st.panes[0];

  // Row 0: tmux-style top status bar
  const running = st.runningProjects?.length
    ? st.runningProjects
    : focusedPane.swarm
      ? [{ name: focusedPane.swarm.swarmName, url: focusedPane.currentUrl, projectRoot: focusedPane.swarm.projectRoot }]
      : [];
  const winTabs = running
    .map((p, idx) => {
      const isCur = p.url === focusedPane.currentUrl || p.projectRoot === focusedPane.swarm?.projectRoot;
      return isCur
        ? `${C.bold}${C.fgBrightYellow}[${idx}:${p.name}*]${C.reset}${C.bgBar}${C.fgWhite}`
        : `${idx}:${p.name}`;
    })
    .join(' ');
  const leaderStr = focusedPane.swarm?.leaderMemberId ? `★@${focusedPane.swarm.leaderMemberId}` : 'Peers';
  const budgetStr = focusedPane.swarm
    ? `${focusedPane.swarm.autoDispatchesUsed}/${focusedPane.swarm.maxAutoDispatches}`
    : '0/0';
  const splitTag =
    st.panes.length > 1 ? ` ${C.fgBrightCyan}[${st.panes.length}P${st.zoomed ? '·Z' : ''}]${C.reset}${C.bgBar}${C.fgWhite}` : '';
  const connStr = focusedPane.connected
    ? `${C.fgBrightGreen}●Live${C.reset}${C.bgBar}${C.fgWhite}`
    : `${C.fgBrightYellow}○Sync${C.reset}${C.bgBar}${C.fgWhite}`;
  const pauseTag = focusedPane.swarm?.paused ? ` ${C.fgBrightYellow}[PAUSED]${C.reset}${C.bgBar}${C.fgWhite}` : '';
  const topBar = `${C.bgBar}${C.fgWhite}${padVisible(
    ` ◈ Swarm it │ ${winTabs}${splitTag} │ ${leaderStr} │ ${budgetStr} │ ${connStr}${pauseTag}`,
    W
  )}${C.reset}`;

  const bodyH = Math.max(4, H - 4);
  let bodyRows;
  if (st.panes.length === 1 || st.zoomed) {
    const leftW = Math.min(34, Math.max(14, Math.floor(W * 0.28)));
    const rightW = Math.max(16, W - leftW - 1);
    const leftLines = buildLeftPaneLines(focusedPane, leftW, bodyH);
    const rightLines = buildBoardPaneLines(focusedPane, rightW, bodyH);
    bodyRows = [];
    for (let i = 0; i < bodyH; i++) {
      bodyRows.push(padVisible(`${leftLines[i]}${C.fgGray}│${C.reset}${rightLines[i]}`, W));
    }
  } else {
    bodyRows = renderSplitPanesBody(st.panes, st.focusedIdx, st.layout, W, bodyH);
  }

  const frame = [topBar, ...bodyRows];

  // Divider row (tmux display-message flash line)
  if (st.flash) {
    const flashText = truncateVisible(` ${st.flash} `, Math.max(6, W - 4));
    const rest = Math.max(0, W - displayWidth(flashText) - 2);
    frame.push(padVisible(`${C.fgGray}──${C.fgBrightYellow}${flashText}${C.fgGray}${'─'.repeat(rest)}${C.reset}`, W));
  } else {
    frame.push(`${C.fgGray}${'─'.repeat(W)}${C.reset}`);
  }

  // Input row (shows focused pane label when split!)
  const paneTag = st.panes.length > 1 ? `[${focusedPane.swarm?.swarmName || st.focusedIdx}] ` : '';
  const promptPrefix = st.commandMode
    ? `${C.bold}${C.fgBrightYellow}${paneTag}:${C.reset} `
    : `${C.bold}${C.fgBrightCyan}${paneTag}>${C.reset} `;
  const prefixW = displayWidth(promptPrefix);
  const inputText = st.input || '';
  const maxInputW = Math.max(8, W - prefixW - 1);
  const shownInput = tailVisible(inputText, maxInputW);
  frame.push(padVisible(`${promptPrefix}${shownInput}`, W));

  // Bottom tmux hint / prefix bar
  const bottomBar = st.prefixActive
    ? `${C.bgPrefix}${C.fgBlack}${C.bold}${padVisible(
        ' [PREFIX ^B]  % VSplit  " HSplit  o NextPane  z Zoom  x Close  Space Layout  w Projects  ? Help  d Detach ',
        W
      )}${C.reset}`
    : `${C.bgBar}${C.fgWhite}${padVisible(
        ' ^B ? Help │ ^B %/" Split │ ^B o Pane │ ^B z Zoom │ ^B w Projects │ ^B a Approve │ ^B b Web │ ^B d Detach ',
        W
      )}${C.reset}`;
  frame.push(bottomBar);

  // Overlays
  if (st.overlay === 'help') {
    const helpLines = [
      `${C.bold}${C.fgBrightYellow}tmux Multi-Pane & Project Shortcuts (Ctrl+B then key):${C.reset}`,
      `  ${C.fgBrightCyan}^B % / "${C.reset}     Vertical (side-by-side) / Horizontal split pane`,
      `  ${C.fgBrightCyan}^B o / ←→↑↓${C.reset}  Switch focused pane   ${C.fgBrightCyan}^B Space${C.reset} Cycle layout`,
      `  ${C.fgBrightCyan}^B z / x${C.reset}     Zoom fullscreen / Close focused pane`,
      `  ${C.fgBrightCyan}^B w${C.reset}         Project switcher / 切换或新建并行项目`,
      `  ${C.fgBrightCyan}^B n / p / 0-9${C.reset} Switch project in focused pane`,
      `  ${C.fgBrightCyan}^B c / i${C.reset}     Create new project / Import from Codex or AGY`,
      `  ${C.fgBrightCyan}^B t / a / l${C.reset} Cycle side tab / Approvals / Cycle Leader`,
      `  ${C.fgBrightCyan}^B b / d${C.reset}     Open Web Dashboard / Detach (Hubs keep running!)`,
      '',
      `${C.bold}${C.fgBrightYellow}Slash Commands (type in bottom input bar):${C.reset}`,
      `  /split [proj]  /hsplit [proj]  /close  /zoom  /import`,
      `  /blind <prompt>  /reveal <id>  /critique <id>  /rollover <member>`,
      `  /spawn <name> <codex|agy> <brief>  /fork <src> <new>  /lead <name|none>`,
      `  /rename <old> <new>  /role <name> <role>  /remove <name>  /compact`,
      `  /task <title> | /task submit|approve|reject <id>  /mem [note]  /charter [init]`,
      `  /config <max-turns|timeout|cross-project|verify-cmd|context-policy|goal> <val>`,
      '',
      `${C.dim}Press Esc, q, or ? to close.${C.reset}`,
    ];
    return overlayBox(frame, W, H, 'Swarm it — tmux Multi-Pane Shortcuts (Ctrl+B ?)', helpLines);
  }

  if (st.overlay === 'projects') {
    const projLines = [
      `${C.dim}↑/↓ + Enter switch pane · s open in split · c new · i import Codex/AGY · Esc close:${C.reset}`,
      '',
    ];
    running.forEach((p, idx) => {
      const sel = idx === st.overlayIndex;
      const isCur = p.url === focusedPane.currentUrl || p.projectRoot === focusedPane.swarm?.projectRoot;
      const prefix = sel ? `${C.bgSel}${C.bold} ▶ ` : '   ';
      const suffix = sel ? C.reset : '';
      projLines.push(
        `${prefix}[${idx}] ${p.name}${isCur ? ' (focused)' : ''}  ${p.url}  ${p.projectRoot}${suffix}`
      );
    });
    if (!running.length) {
      projLines.push(`  ${C.dim}(no other running projects)${C.reset}`);
    }
    return overlayBox(frame, W, H, 'Projects — Switch / Split / Create (Ctrl+B w)', projLines);
  }

  if (st.overlay === 'import') {
    const items = st.importItems || [];
    const impLines = [
      `${C.dim}↑/↓ + Enter import project (original Codex/AGY AI becomes Leader) · Esc close:${C.reset}`,
      '',
    ];
    items.slice(0, 14).forEach((item, idx) => {
      const sel = idx === st.overlayIndex;
      const badge = item.source === 'codex' ? `${C.fgBrightGreen}[Codex]` : `${C.fgBrightCyan}[AGY]  `;
      const prefix = sel ? `${C.bgSel}${C.bold} ▶ ` : '   ';
      const suffix = sel ? C.reset : '';
      impLines.push(
        `${prefix}${badge}${C.reset}${sel ? C.bgSel : ''} ${item.name}  ${C.dim}${item.projectRoot}${suffix}`
      );
    });
    if (!items.length) {
      impLines.push(`  ${C.dim}No local Codex or AGY projects discovered.${C.reset}`);
    }
    return overlayBox(frame, W, H, 'Import Project from Codex / AGY (Ctrl+B i)', impLines);
  }

  if (st.overlay === 'approvals') {
    const pending = (focusedPane.pendingApprovals || []).filter((a) => a.status === 'pending');
    const appLines = [];
    if (!pending.length) {
      appLines.push(`  ${C.fgGreen}No pending approvals in this pane.${C.reset}`);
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
        const qs =
          Array.isArray(a.detail?.questions) && a.detail.questions.length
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
 * Interactive tmux-style multi-pane terminal console attached to one or more live Swarm it Hubs.
 */
export async function runTui({ project = null, projects = [], url = null, split = false } = {}) {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error(
      'Interactive TUI requires a TTY terminal. Use CLI subcommands (`swarmit status`, `swarmit say`, etc.) in non-interactive shells.'
    );
  }

  const initialUrls = [];
  const runningNow = listRunningProjects();
  if (url) {
    initialUrls.push(url);
  } else if (Array.isArray(projects) && projects.length > 0) {
    for (const sel of projects.slice(0, 4)) {
      const c = new SwarmClient({ project: sel });
      if (!initialUrls.includes(c.url)) initialUrls.push(c.url);
    }
  } else if (split && runningNow.length > 1) {
    for (const p of runningNow.slice(0, 4)) initialUrls.push(p.url);
  } else {
    try {
      const c = new SwarmClient({ project });
      initialUrls.push(c.url);
    } catch (err) {
      if (runningNow.length > 0 && !project) {
        initialUrls.push(runningNow[0].url);
      } else {
        throw new Error(
          `${err.message}\nTip: run \`swarmit up -A\` to start & attach, or \`swarmit ls\` to list running projects.`
        );
      }
    }
  }

  const st = {
    panes: [],
    focusedIdx: 0,
    layout: 'even-h',
    zoomed: false,
    runningProjects: runningNow,
    importItems: [],
    input: '',
    history: [],
    historyIdx: -1,
    commandMode: false,
    prefixActive: false,
    overlay: null,
    overlayIndex: 0,
    approvalDraft: null,
    flash: '',
  };

  // Per-pane runtime handles: { client, sseAbort }
  const paneHandles = [];
  let flashTimer = null;
  let closed = false;

  const focusedPane = () => st.panes[st.focusedIdx] || st.panes[0];
  const focusedClient = () => paneHandles[st.focusedIdx]?.client || paneHandles[0]?.client;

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
    if (closed || !st.panes.length) return;
    const cols = process.stdout.columns || 100;
    const rows = process.stdout.rows || 30;
    const lines = renderTuiFrame(st, { cols, rows });
    const buf = `${ESC}[?25l${ESC}[H${lines.join('\r\n')}${ESC}[K`;
    const fp = focusedPane();
    const paneTag = st.panes.length > 1 ? `[${fp.swarm?.swarmName || st.focusedIdx}] ` : '';
    const promptW = displayWidth(`${paneTag}> `);
    const shownInput = tailVisible(st.input || '', Math.max(8, cols - promptW - 1));
    const cursorRow = rows - 1;
    const cursorCol = Math.min(cols, promptW + displayWidth(shownInput) + 1);
    process.stdout.write(`${buf}${ESC}[${cursorRow};${cursorCol}H${ESC}[?25h`);
  };

  const applySnapshotToPane = (pane, data, fallbackUrl) => {
    pane.currentUrl = data.url || fallbackUrl;
    pane.lastEventId = Number(data.latestEventId || 0);
    pane.swarm = data.swarm;
    pane.members = data.members || [];
    pane.posts = data.posts || [];
    pane.tasks = data.tasks || [];
    pane.pendingApprovals = data.pendingApprovals || [];
    pane.linkedProjects = data.linkedProjects || [];
    pane.sharedMemory = data.sharedMemory || { content: '', rev: 1 };
    pane.liveStreams = data.liveStreams || {};
    pane.contextUsages = data.contextUsages || {};
    pane.git = data.git || pane.git;
    if (Array.isArray(data.runningProjects)) st.runningProjects = data.runningProjects;
  };

  const startPaneSse = (pane, handle) => {
    if (handle.sseAbort) handle.sseAbort.abort();
    const ac = new AbortController();
    handle.sseAbort = ac;
    const targetUrl = `${handle.client.url}/api/events?since=${pane.lastEventId || 0}`;

    (async () => {
      try {
        const res = await fetch(targetUrl, {
          headers: { Accept: 'text/event-stream' },
          signal: ac.signal,
        });
        if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
        pane.connected = true;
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
          if (eventId && Number(eventId) > pane.lastEventId) pane.lastEventId = Number(eventId);
          try {
            const payload = JSON.parse(raw);
            if (eventName === 'swarm.updated') pane.swarm = payload;
            else if (eventName === 'member.added' || eventName === 'member.updated') {
              const idx = pane.members.findIndex((m) => m.name === payload.name);
              if (idx === -1) pane.members.push(payload);
              else pane.members[idx] = payload;
              if (payload.status !== 'active') delete pane.activities[payload.name];
            } else if (eventName === 'member.activity') {
              pane.activities[payload.memberName] = payload.activity;
            } else if (eventName === 'member.stream') {
              if (!pane.liveStreams) pane.liveStreams = {};
              if (payload.done) delete pane.liveStreams[payload.memberName];
              else pane.liveStreams[payload.memberName] = payload;
            } else if (eventName === 'member.context') {
              if (!pane.contextUsages) pane.contextUsages = {};
              if (payload?.memberName) pane.contextUsages[payload.memberName] = payload;
            } else if (eventName === 'post.created') {
              if (!pane.posts.some((p) => p.id === payload.id)) pane.posts.push(payload);
              if (pane.liveStreams && payload.author) delete pane.liveStreams[payload.author];
            } else if (eventName === 'task.updated') {
              const idx = pane.tasks.findIndex((t) => t.id === payload.id);
              if (idx === -1) pane.tasks.push(payload);
              else pane.tasks[idx] = payload;
            } else if (eventName === 'approval.created' || eventName === 'approval.resolved') {
              const idx = pane.pendingApprovals.findIndex((a) => a.id === payload.id);
              if (payload.status !== 'pending') {
                if (idx !== -1) pane.pendingApprovals.splice(idx, 1);
              } else if (idx === -1) {
                pane.pendingApprovals.push(payload);
              } else {
                pane.pendingApprovals[idx] = payload;
              }
            } else if (eventName === 'links.updated') {
              pane.linkedProjects = payload;
            } else if (eventName === 'memory.shared.updated') {
              handle.client.readSharedMemory().then((m) => {
                pane.sharedMemory = m;
                paint();
              }).catch(() => {});
            } else if (eventName === 'resync' || eventName === 'member.renamed' || eventName === 'blind.updated') {
              handle.client.getState().then((d) => {
                applySnapshotToPane(pane, d, handle.client.url);
                paint();
              }).catch(() => {});
            }
            paint();
          } catch {
            // Ignore keepalive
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
            if (!line) dispatchEvent();
            else if (line.startsWith('event:')) eventName = line.slice(6).trim();
            else if (line.startsWith('id:')) eventId = line.slice(3).trim();
            else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
          }
        }
      } catch {
        // Reconnect below
      } finally {
        if (!closed && !handle.closed && handle.sseAbort === ac) {
          pane.connected = false;
          paint();
          setTimeout(() => {
            if (!closed && !handle.closed && handle.sseAbort === ac) startPaneSse(pane, handle);
          }, 1500);
        }
      }
    })();
  };

  const addPane = async (targetUrl, { layout = null } = {}) => {
    if (st.panes.length >= 4) {
      setFlash('Maximum 4 split panes reached (close one with ^B x).');
      return;
    }
    const nextClient = new SwarmClient({ url: targetUrl });
    const data = await nextClient.getState();
    const pane = createEmptyPane(targetUrl);
    const handle = { client: nextClient, sseAbort: null };
    applySnapshotToPane(pane, data, targetUrl);
    st.panes.push(pane);
    paneHandles.push(handle);
    st.focusedIdx = st.panes.length - 1;
    st.zoomed = false;
    if (layout) st.layout = layout;
    startPaneSse(pane, handle);
    paint();
  };

  const closeFocusedPane = () => {
    if (st.panes.length <= 1) {
      setFlash('Last pane open — press ^B d to detach cleanly.');
      return;
    }
    const handle = paneHandles[st.focusedIdx];
    if (handle) {
      handle.closed = true;
      const oldAbort = handle.sseAbort;
      handle.sseAbort = null;
      if (oldAbort) oldAbort.abort();
    }
    st.panes.splice(st.focusedIdx, 1);
    paneHandles.splice(st.focusedIdx, 1);
    st.focusedIdx = Math.min(st.focusedIdx, st.panes.length - 1);
    st.zoomed = false;
    st.approvalDraft = null;
    setFlash(`Closed pane (${st.panes.length} remaining).`);
  };

  const switchFocusedPaneTo = async (target) => {
    if (!target?.url) return;
    const nextClient = new SwarmClient({ url: target.url });
    const data = await nextClient.getState();
    const pane = focusedPane();
    const handle = paneHandles[st.focusedIdx];
    handle.client = nextClient;
    pane.activities = {};
    pane.scrollOffset = 0;
    st.overlay = null;
    st.approvalDraft = null;
    applySnapshotToPane(pane, data, target.url);
    startPaneSse(pane, handle);
    setFlash(`Pane [${st.focusedIdx}] -> ${pane.swarm?.swarmName || target.name} (${target.url})`);
  };

  const splitNextProject = async (direction = 'even-h', selector = null) => {
    st.runningProjects = listRunningProjects();
    let targetUrl = null;
    if (selector) {
      const hit = findRunningProject(selector);
      if (!hit) throw new Error(`Running project "${selector}" not found.`);
      targetUrl = hit.url;
    } else {
      const openUrls = new Set(st.panes.map((p) => p.currentUrl));
      const unopened = st.runningProjects.find((p) => !openUrls.has(p.url));
      targetUrl = unopened ? unopened.url : focusedPane().currentUrl;
    }
    await addPane(targetUrl, { layout: direction });
    setFlash(`Opened split pane [${st.focusedIdx}] (${focusedPane().swarm?.swarmName || targetUrl})`);
  };

  const cycleProjectInFocusedPane = async (delta) => {
    st.runningProjects = listRunningProjects();
    if (st.runningProjects.length < 2) {
      setFlash('Only 1 Swarm project running. Press ^B c to launch another or ^B i to import.');
      return;
    }
    const curUrl = focusedPane().currentUrl;
    const idx = st.runningProjects.findIndex((p) => p.url === curUrl);
    const nextIdx = ((idx === -1 ? 0 : idx) + delta + st.runningProjects.length) % st.runningProjects.length;
    await switchFocusedPaneTo(st.runningProjects[nextIdx]);
  };

  const cycleLeader = async () => {
    const pane = focusedPane();
    const alive = (pane.members || []).filter((m) => m.status !== 'killed');
    const options = [null, ...alive.map((m) => m.name)];
    const cur = pane.swarm?.leaderMemberId || null;
    const next = options[(options.indexOf(cur) + 1) % options.length];
    await focusedClient().updateSwarm({ leaderMemberId: next });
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
    for (const h of paneHandles) {
      if (h?.sseAbort) h.sseAbort.abort();
    }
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
    const pane = focusedPane();
    const client = focusedClient();

    if (cmd === 'q' || cmd === 'quit' || cmd === 'detach' || cmd === 'exit') {
      cleanupAndExit(`Detached from Swarm it (${st.panes.length} pane(s)). Hubs remain running.`);
      return;
    }
    if (cmd === 'help' || cmd === '?') {
      st.overlay = 'help';
      paint();
      return;
    }
    if (cmd === 'split' || cmd === 'vsplit') {
      await splitNextProject('even-h', rest.join(' ') || null);
      return;
    }
    if (cmd === 'hsplit') {
      await splitNextProject('even-v', rest.join(' ') || null);
      return;
    }
    if (cmd === 'close') {
      closeFocusedPane();
      return;
    }
    if (cmd === 'zoom') {
      st.zoomed = !st.zoomed;
      setFlash(st.zoomed ? 'Zoomed focused pane.' : 'Restored split layout.');
      return;
    }
    if (cmd === 'layout') {
      st.layout = LAYOUT_ORDER[(LAYOUT_ORDER.indexOf(st.layout) + 1) % LAYOUT_ORDER.length];
      setFlash(`Layout: ${st.layout}`);
      return;
    }
    if (cmd === 'clear') {
      pane.scrollOffset = 0;
      paint();
      return;
    }
    if (cmd === 'open') {
      openBrowserUrl(pane.currentUrl);
      setFlash(`Opened ${pane.currentUrl} in browser`);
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
      if (SIDE_PANES.includes(target) || target === 'links') pane.sidePane = target;
      else pane.sidePane = SIDE_PANES[(SIDE_PANES.indexOf(pane.sidePane) + 1) % SIDE_PANES.length];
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
        st.overlayIndex = Math.max(0, st.runningProjects.findIndex((p) => p.url === pane.currentUrl));
        paint();
        return;
      }
      const found = findRunningProject(rest.join(' '));
      if (!found) throw new Error(`Running project "${rest.join(' ')}" not found.`);
      await switchFocusedPaneTo(found);
      return;
    }
    if (cmd === 'new' || cmd === 'up') {
      const dir = rest[0];
      if (!dir) throw new Error('Usage: /new <dir> [peers|codex|agy|empty]');
      const preset = rest[1] || 'peers';
      setFlash(`Launching Swarm for ${dir}...`, 8000);
      const res = await client.spawnProject({ projectPath: dir, createDir: true, preset });
      st.runningProjects = res.projects || listRunningProjects();
      await switchFocusedPaneTo(res.project);
      return;
    }
    if (cmd === 'import') {
      const disc = discoverImportableProjects();
      st.importItems = disc.all;
      st.overlay = 'import';
      st.overlayIndex = 0;
      paint();
      return;
    }
    if (cmd === 'spawn') {
      const [name, engine, ...briefParts] = rest;
      if (!name || !engine) throw new Error('Usage: /spawn <name> <codex|agy> <brief>');
      const res = await client.addMember({
        name,
        engine,
        workspaceMode: 'auto',
        brief: briefParts.join(' ') || `Collaborate as @${name}`,
        wakeImmediately: true,
      });
      setFlash(`Spawned @${res.member.name} [${res.member.engine}] (${res.member.workspaceMode})`);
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
    if (cmd === 'rollover') {
      const [rawTarget, ...summaryParts] = rest;
      const target = String(rawTarget || '').replace(/^@+/, '').trim();
      if (!target) throw new Error('Usage: /rollover <member> [handoff summary]');
      const res = await client.rolloverMember(target, {
        summary: summaryParts.join(' ').trim(),
        reason: 'TUI /rollover',
        wake: false,
      });
      setFlash(`Rolled over @${res.member.name} (archived #${(res.member.sessionHistory || []).length})`);
      return;
    }
    if (cmd === 'blind') {
      const prompt = rest.join(' ').trim();
      if (!prompt) throw new Error('Usage: /blind <prompt>');
      const res = await client.postBoard({ body: prompt, blind: true });
      const rid = res.blindRound?.id ? ` #${res.blindRound.id}` : '';
      setFlash(`Started Blind Round${rid} -> ${(res.wokeMembers || []).map((m) => `@${m}`).join(', ')}`);
      return;
    }
    if (cmd === 'reveal') {
      const id = Number(rest[0]);
      if (!id) throw new Error('Usage: /reveal <blind-round-id>');
      await client.revealBlindRound(id);
      setFlash(`Revealed Blind Round #${id}`);
      return;
    }
    if (cmd === 'critique') {
      const id = Number(rest[0]);
      if (!id) throw new Error('Usage: /critique <blind-round-id>');
      await client.critiqueBlindRound(id);
      setFlash(`Launched 1-round cross-critique for Blind Round #${id}`);
      return;
    }
    if (cmd === 'rename') {
      const [oldN, newN] = rest;
      if (!oldN || !newN) throw new Error('Usage: /rename <old-name> <new-name>');
      const res = await client.updateMember(oldN, { newName: newN });
      setFlash(`Renamed @${oldN} -> @${res.member.name}`);
      return;
    }
    if (cmd === 'role') {
      const [target, ...roleParts] = rest;
      if (!target || !roleParts.length) throw new Error('Usage: /role <member> <new role title>');
      const res = await client.updateMember(target, { role: roleParts.join(' ') });
      setFlash(`Updated @${res.member.name} role -> ${res.member.role}`);
      return;
    }
    if (cmd === 'remove' || cmd === 'kill') {
      const target = rest[0];
      if (!target) throw new Error('Usage: /remove <member>');
      await client.memberAction(target, 'kill', {});
      setFlash(`Retired @${target}`);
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
    if (cmd === 'compact') {
      const targets = rest.map((s) => s.replace(/^@+/, '').toLowerCase()).filter(Boolean);
      setFlash('Running native /compact...');
      const res = await client.compact({ targets: targets.length ? targets : null });
      const summary = (res.results || [])
        .map((r) => (r.ok ? `@${r.member} ✓` : `@${r.member} (${r.error})`))
        .join(' · ');
      setFlash(`/compact: ${summary || 'done'}`, 5000);
      return;
    }
    if (cmd === 'config' || cmd === 'set') {
      const [key, ...valParts] = rest;
      const val = valParts.join(' ').trim();
      if (!key) {
        const sw = pane.swarm;
        setFlash(
          `turns=${sw.maxAutoDispatches} members=${sw.maxMembers} timeout=${sw.turnTimeoutSec}s cross=${sw.crossProjectAccess || 'off'} ctx=${sw.contextOverflowPolicy || 'warn'}`,
          6000
        );
        return;
      }
      const patch = {};
      if (key === 'max-turns' || key === 'turns' || key === 'max-hops') patch.maxAutoDispatches = Number(val);
      else if (key === 'max-members' || key === 'members') patch.maxMembers = Number(val);
      else if (key === 'timeout' || key === 'turn-timeout') patch.turnTimeoutSec = Number(val);
      else if (key === 'cross-project' || key === 'cross') patch.crossProjectAccess = val;
      else if (key === 'verify-cmd' || key === 'verify') patch.verifyCommand = val;
      else if (key === 'context-policy' || key === 'ctx-policy') patch.contextOverflowPolicy = val;
      else if (key === 'goal') patch.swarmGoal = val;
      else if (key === 'name') patch.swarmName = val;
      else if (key === 'approvals') patch.approvalMode = val;
      else if (key === 'isolate-mem') patch.isolateCodexMemories = val === 'true' || val === '1';
      else throw new Error('Keys: max-turns | max-members | timeout | cross-project | verify-cmd | context-policy | goal | name');
      await client.updateSwarm(patch);
      setFlash(`Updated ${key} = ${val}`);
      return;
    }
    if (cmd === 'charter') {
      const sub = rest[0]?.toLowerCase();
      const data = await client.readCharter();
      if (sub === 'init') {
        const res = await client.writeCharter({ content: data.defaultTemplate || '' });
        setFlash(`Initialized ${res.charter.relativePath}`);
      } else {
        setFlash(data.charter?.exists ? `Charter active: ${data.charter.relativePath}` : 'No SWARM.md yet — run /charter init');
      }
      return;
    }
    if (cmd === 'mem') {
      const note = rest.join(' ').trim();
      if (!note) {
        pane.sidePane = 'shared';
        paint();
        return;
      }
      const res = await client.writeSharedMemory({ mode: 'append', content: note });
      pane.sharedMemory = res;
      setFlash(`Appended shared memory (rev ${res.rev})`);
      return;
    }
    if (cmd === 'task') {
      const sub = rest[0]?.toLowerCase();
      if (!sub) {
        pane.sidePane = 'tasks';
        paint();
        return;
      }
      if (sub === 'submit') {
        const id = Number(rest[1]);
        if (!id) throw new Error('Usage: /task submit <id> [summary]');
        const res = await client.submitTask(id, { summary: rest.slice(2).join(' ') });
        setFlash(`Submitted Quest #${id} -> [${res.task.status}]`);
        return;
      }
      if (sub === 'approve' || sub === 'reject') {
        const id = Number(rest[1]);
        const note = rest.slice(2).join(' ').trim();
        if (!id || (sub === 'reject' && !note)) throw new Error(`Usage: /task ${sub} <id> ${sub === 'reject' ? '<reason>' : '[note]'}`);
        const res = await client.reviewTask(id, { decision: sub, note });
        setFlash(`Quest #${id} ${sub}d -> [${res.task.status}]`);
        return;
      }
      const title = (sub === 'add' ? rest.slice(1) : rest).join(' ').trim();
      if (!title) throw new Error('Usage: /task <title> | /task submit|approve|reject <id>');
      const res = await client.createTask({ title });
      setFlash(`Created Quest #${res.task.id}: ${res.task.title}`);
      return;
    }
    if (cmd === 'link') {
      const target = rest[0];
      if (!target) {
        pane.sidePane = 'links';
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

    const pane = focusedPane();
    const client = focusedClient();

    if (st.overlay === 'approvals') {
      const pending = (pane.pendingApprovals || []).filter((a) => a.status === 'pending');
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
        pane.scrollOffset = 0;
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
    const pane = focusedPane();
    const candidates = token.startsWith('@')
      ? ['@all', ...(pane.members || []).filter((x) => x.status !== 'killed').map((x) => `@${x.name}`)]
      : TUI_COMMANDS;
    const matches = candidates.filter((c) => c.toLowerCase().startsWith(token.toLowerCase()));
    if (matches.length === 1) {
      st.input = `${st.input.slice(0, st.input.length - token.length)}${matches[0]} `;
      paint();
    } else if (matches.length > 1) {
      setFlash(matches.slice(0, 6).join('  '), 2500);
    }
  };

  const handlePrefixKey = async (seq) => {
    st.prefixActive = false;
    const ch = seq[0] || '';
    if (ch === 'd' || ch === 'D') {
      cleanupAndExit(`Detached from Swarm it (${st.panes.length} pane(s)). Hubs remain running.`);
      return;
    }
    if (ch === '%') {
      await splitNextProject('even-h').catch((err) => setFlash(`Error: ${err.message}`));
      return;
    }
    if (ch === '"') {
      await splitNextProject('even-v').catch((err) => setFlash(`Error: ${err.message}`));
      return;
    }
    if (ch === 'o' || ch === ';' || ch === '\t' || seq === `${ESC}[C` || seq === `${ESC}[B`) {
      if (st.panes.length > 1) {
        st.focusedIdx = (st.focusedIdx + 1) % st.panes.length;
        st.approvalDraft = null;
        setFlash(`Focused pane [${st.focusedIdx}] ${focusedPane().swarm?.swarmName || ''}`);
      }
      return;
    }
    if (seq === `${ESC}[D` || seq === `${ESC}[A`) {
      if (st.panes.length > 1) {
        st.focusedIdx = (st.focusedIdx - 1 + st.panes.length) % st.panes.length;
        st.approvalDraft = null;
        setFlash(`Focused pane [${st.focusedIdx}] ${focusedPane().swarm?.swarmName || ''}`);
      }
      return;
    }
    if (ch === ' ') {
      st.layout = LAYOUT_ORDER[(LAYOUT_ORDER.indexOf(st.layout) + 1) % LAYOUT_ORDER.length];
      setFlash(`Layout: ${st.layout}`);
      return;
    }
    if (ch === 'z' || ch === 'Z') {
      st.zoomed = !st.zoomed;
      setFlash(st.zoomed ? 'Zoomed focused pane' : 'Unzoomed split panes');
      return;
    }
    if (ch === 'x' || ch === 'X') {
      closeFocusedPane();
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
      st.overlayIndex = Math.max(0, st.runningProjects.findIndex((p) => p.url === focusedPane().currentUrl));
      paint();
      return;
    }
    if (ch === 'i' || ch === 'I') {
      st.importItems = discoverImportableProjects().all;
      st.overlay = st.overlay === 'import' ? null : 'import';
      st.overlayIndex = 0;
      paint();
      return;
    }
    if (ch === 'a' || ch === 'A') {
      st.overlay = st.overlay === 'approvals' ? null : 'approvals';
      paint();
      return;
    }
    if (ch === 't' || ch === 'T') {
      const pane = focusedPane();
      pane.sidePane = SIDE_PANES[(SIDE_PANES.indexOf(pane.sidePane) + 1) % SIDE_PANES.length];
      paint();
      return;
    }
    if (ch === 'n' || ch === 'N') {
      await cycleProjectInFocusedPane(1).catch((err) => setFlash(`Error: ${err.message}`));
      return;
    }
    if (ch === 'p' || ch === 'P') {
      await cycleProjectInFocusedPane(-1).catch((err) => setFlash(`Error: ${err.message}`));
      return;
    }
    if (/^[0-9]$/.test(ch)) {
      st.runningProjects = listRunningProjects();
      const target = st.runningProjects[Number(ch)];
      if (target) await switchFocusedPaneTo(target).catch((err) => setFlash(`Error: ${err.message}`));
      else setFlash(`No project at window [${ch}]`);
      return;
    }
    if (ch === 'c' || ch === 'C') {
      st.overlay = null;
      st.commandMode = false;
      st.input = '/new ';
      setFlash('Type directory path and press Enter (e.g. /new ~/code/my-app)');
      return;
    }
    if (ch === 'l' || ch === 'L') {
      await cycleLeader().catch((err) => setFlash(`Error: ${err.message}`));
      return;
    }
    if (ch === 'b' || ch === 'B' || ch === 'O') {
      openBrowserUrl(focusedPane().currentUrl);
      setFlash(`Opened ${focusedPane().currentUrl} in browser`);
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
      cleanupAndExit(`Detached from Swarm it (${st.panes.length} pane(s)). Hubs remain running.`);
      return;
    }

    if (str.startsWith('\x02')) {
      if (str.length === 1) {
        st.prefixActive = !st.prefixActive;
        paint();
        return;
      }
      st.prefixActive = false;
      await handlePrefixKey(str.slice(1));
      return;
    }

    if (st.prefixActive) {
      await handlePrefixKey(str);
      return;
    }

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
        setFlash('Type directory path and press Enter (e.g. /new ~/code/my-app)');
        return;
      }
      if (str === 'i' || str === 'I') {
        st.importItems = discoverImportableProjects().all;
        st.overlay = 'import';
        st.overlayIndex = 0;
        paint();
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
      if (str === 's' || str === 'S') {
        const target = st.runningProjects[st.overlayIndex];
        st.overlay = null;
        if (target) await addPane(target.url, { layout: 'even-h' }).catch((e) => setFlash(`Error: ${e.message}`));
        return;
      }
      if (str === '\r' || str === '\n') {
        const target = st.runningProjects[st.overlayIndex];
        if (target) await switchFocusedPaneTo(target).catch((err) => setFlash(`Error: ${err.message}`));
        return;
      }
      return;
    }

    if (st.overlay === 'import') {
      if (str === ESC || str === 'q') {
        st.overlay = null;
        paint();
        return;
      }
      if (str === `${ESC}[A` || str === 'k') {
        st.overlayIndex = Math.max(0, st.overlayIndex - 1);
        paint();
        return;
      }
      if (str === `${ESC}[B` || str === 'j') {
        st.overlayIndex = Math.min(Math.max(0, (st.importItems?.length || 1) - 1), st.overlayIndex + 1);
        paint();
        return;
      }
      if (str === '\r' || str === '\n') {
        const item = st.importItems?.[st.overlayIndex];
        if (item) {
          st.overlay = null;
          setFlash(`Importing ${item.name} from ${item.source.toUpperCase()}...`, 8000);
          const res = await focusedClient().importProject({
            projectPath: item.projectRoot,
            importFrom: item.source,
            importSession: item.sessionId,
            importTitle: item.title,
          });
          st.runningProjects = res.projects || listRunningProjects();
          await switchFocusedPaneTo(res.project);
        }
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
      const pane = focusedPane();
      const pending = (pane.pendingApprovals || []).filter((a) => a.status === 'pending');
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
          await focusedClient().resolveApproval(a.id, { decision });
          setFlash(`Approval #${a.id} -> ${decision}`);
          if (pending.length <= 1) st.overlay = null;
        }
        return;
      }
    }

    if (str === `${ESC}[5~`) {
      focusedPane().scrollOffset += 8;
      paint();
      return;
    }
    if (str === `${ESC}[6~`) {
      focusedPane().scrollOffset = Math.max(0, focusedPane().scrollOffset - 8);
      paint();
      return;
    }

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
      st.input = '';
      paint();
      return;
    }

    if (str === '\x17') {
      st.input = st.input.replace(/\S+\s*$/, '');
      paint();
      return;
    }

    if (!str.startsWith(ESC) && !/^[\x00-\x1f]+$/.test(str)) {
      st.input += str.replace(/[\r\n]/g, ' ');
      paint();
    }
  };

  process.stdout.write(`${ESC}[?1049h${ESC}[2J${ESC}[H`);
  process.stdin.setRawMode(true);
  process.stdin.resume();
  process.stdin.on('data', onData);
  process.stdout.on('resize', paint);

  const onSig = () => cleanupAndExit();
  process.once('SIGTERM', onSig);
  process.once('SIGINT', onSig);

  try {
    for (const u of initialUrls) {
      await addPane(u);
    }
    st.focusedIdx = 0;
    paint();
    await donePromise;
  } finally {
    process.off('SIGTERM', onSig);
    process.off('SIGINT', onSig);
    cleanupAndExit();
  }
}
