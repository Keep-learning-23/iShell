'use strict';

const OSC_PROMPT_START = '\u001b]133;A\u0007';
const MAX_PAGES = 500;
const FALLBACK_IDLE_MS = 300;

const ANSI16 = [
  '#1b1f27', '#e06c75', '#98c379', '#e5c07b',
  '#61afef', '#c678dd', '#56b6c2', '#abb2bf',
  '#5c6370', '#ef8b93', '#b3e08f', '#f0d194',
  '#8cc4f5', '#d9a4ef', '#7fd4de', '#ffffff'
];

const THEME = {
  background: '#0f1218',
  foreground: '#d6deeb',
  cursor: '#7dd3fc',
  cursorAccent: '#0f1218',
  selectionBackground: 'rgba(125, 211, 252, 0.25)',
  black: ANSI16[0],
  red: ANSI16[1],
  green: ANSI16[2],
  yellow: ANSI16[3],
  blue: ANSI16[4],
  magenta: ANSI16[5],
  cyan: ANSI16[6],
  white: ANSI16[7],
  brightBlack: ANSI16[8],
  brightRed: ANSI16[9],
  brightGreen: ANSI16[10],
  brightYellow: ANSI16[11],
  brightBlue: ANSI16[12],
  brightMagenta: ANSI16[13],
  brightCyan: ANSI16[14],
  brightWhite: ANSI16[15]
};

const tabs = new Map();
let activeTabId = null;
let tabCounter = 0;

const els = {
  tabs: document.getElementById('tabs'),
  newTab: document.getElementById('new-tab'),
  workspace: document.getElementById('workspace'),
  liveLayer: document.getElementById('live-layer'),
  pageLayer: document.getElementById('page-layer'),
  pageContent: document.getElementById('page-content'),
  prevPage: document.getElementById('prev-page'),
  nextPage: document.getElementById('next-page'),
  pageIndicator: document.getElementById('page-indicator'),
  statusShell: document.getElementById('status-shell'),
  statusIntegration: document.getElementById('status-integration'),
  statusSize: document.getElementById('status-size')
};

function activeTab() {
  return tabs.get(activeTabId) || null;
}

async function createTab() {
  tabCounter += 1;
  const id = `tab-${Date.now()}-${tabCounter}`;

  const host = document.createElement('div');
  host.className = 'terminal-host';
  host.style.display = 'none';
  els.liveLayer.appendChild(host);

  const term = new Terminal({
    fontFamily: '"Cascadia Mono", "JetBrains Mono", "SF Mono", Consolas, Menlo, monospace',
    fontSize: 14,
    lineHeight: 1.25,
    cursorBlink: true,
    cursorStyle: 'bar',
    scrollback: 5000,
    allowProposedApi: true,
    theme: THEME
  });
  const fit = new FitAddon.FitAddon();
  term.loadAddon(fit);
  term.open(host);

  const tab = {
    id,
    host,
    term,
    fit,
    title: `终端 ${tabCounter}`,
    shellName: '-',
    integration: false,
    pages: [],
    viewIndex: -1,
    writeChain: Promise.resolve(),
    fallbackArmed: false,
    fallbackTimer: null,
    exited: false
  };
  tabs.set(id, tab);
  tab.button = createTabButton(tab);
  els.tabs.appendChild(tab.button);

  term.onData((data) => {
    window.ishell.write(id, data);
    if (!tab.integration) armFallback(tab, data);
  });

  setActiveTab(id);

  await new Promise((resolve) => requestAnimationFrame(resolve));
  safeFit(tab);

  const result = await window.ishell.createSession({ id, cols: term.cols, rows: term.rows });
  if (result && result.error) {
    tab.term.write(`\r\n\x1b[31m[iShell] 启动 Shell 失败：${result.error}\x1b[0m\r\n`);
    updateStatus();
    return;
  }

  tab.shellName = result.shell;
  tab.integration = result.integration;
  tab.title = `${result.shell} ${tabCounter}`;
  tab.button.querySelector('.tab-title').textContent = tab.title;
  updateStatus();
  tab.term.focus();
}

function createTabButton(tab) {
  const button = document.createElement('div');
  button.className = 'tab';
  button.setAttribute('role', 'tab');
  button.innerHTML =
    '<span class="tab-title"></span>' +
    '<button class="tab-close" type="button" title="关闭标签 (Ctrl+W)">×</button>';
  button.querySelector('.tab-title').textContent = tab.title;
  button.querySelector('.tab-close').addEventListener('click', (event) => {
    event.stopPropagation();
    closeTab(tab.id);
  });
  button.addEventListener('click', () => setActiveTab(tab.id));
  return button;
}

function setActiveTab(id) {
  const tab = tabs.get(id);
  if (!tab) return;
  activeTabId = id;

  for (const [key, value] of tabs) {
    value.button.classList.toggle('active', key === id);
    value.host.style.display = key === id ? 'block' : 'none';
  }

  if (tab.viewIndex === -1) {
    els.pageLayer.hidden = true;
    els.liveLayer.style.visibility = 'visible';
    requestAnimationFrame(() => {
      safeFit(tab);
      tab.term.focus();
    });
  } else {
    showHistory(tab, tab.viewIndex);
  }

  updateStatus();
  updatePager(tab);
}

function closeTab(id) {
  const tab = tabs.get(id);
  if (!tab) return;

  window.ishell.kill(id);
  clearTimeout(tab.fallbackTimer);
  try {
    tab.term.dispose();
  } catch {
    // 忽略销毁异常
  }
  tab.host.remove();
  tab.button.remove();
  tabs.delete(id);

  if (activeTabId === id) {
    const remaining = [...tabs.keys()];
    if (remaining.length > 0) {
      setActiveTab(remaining[0]);
    } else {
      activeTabId = null;
      createTab();
      return;
    }
  }

  updateStatus();
  updatePager(activeTab());
}

function cycleTab(direction) {
  const ids = [...tabs.keys()];
  if (ids.length < 2) return;
  const current = ids.indexOf(activeTabId);
  const next = (current + direction + ids.length) % ids.length;
  setActiveTab(ids[next]);
}

/* ---------------- 页模型 ---------------- */

function addBoundary(tab) {
  const buffer = tab.term.buffer.active;
  const line = buffer.baseY + buffer.cursorY;
  const last = tab.pages[tab.pages.length - 1];

  if (
    last &&
    last.marker &&
    !last.marker.isDisposed &&
    !last.frozenHtml &&
    isRangeBlank(buffer, last.marker.line, line)
  ) {
    last.marker.dispose();
    last.marker = tab.term.registerMarker(0);
    return;
  }

  const marker = tab.term.registerMarker(0);
  tab.pages.push({ marker, frozenHtml: null });

  while (tab.pages.length > MAX_PAGES) {
    const removed = tab.pages.shift();
    if (removed.marker) removed.marker.dispose();
    if (tab.viewIndex > 0) tab.viewIndex -= 1;
    else if (tab.viewIndex === 0) tab.viewIndex = -1;
  }

  updatePager(tab);
}

function isRangeBlank(buffer, startY, endY) {
  for (let y = startY; y <= endY; y += 1) {
    const line = buffer.getLine(y);
    if (!line) continue;
    if (line.translateToString(true).trim() !== '') return false;
  }
  return true;
}

function armFallback(tab, data) {
  if (!data.includes('\r')) return;
  tab.fallbackArmed = true;
  clearTimeout(tab.fallbackTimer);
  tab.fallbackTimer = setTimeout(() => {
    tab.fallbackArmed = false;
    addBoundary(tab);
  }, FALLBACK_IDLE_MS);
}

function processChunk(tab, data) {
  return new Promise((resolve) => {
    const pieces = [];
    let rest = data;
    let index;
    while ((index = rest.indexOf(OSC_PROMPT_START)) !== -1) {
      pieces.push(rest.slice(0, index));
      pieces.push(null);
      rest = rest.slice(index + OSC_PROMPT_START.length);
    }
    pieces.push(rest);
    writePieces(tab, pieces, 0, resolve);
  });
}

function writePieces(tab, pieces, index, done) {
  if (index >= pieces.length) {
    done();
    return;
  }
  const piece = pieces[index];
  if (piece === null) {
    addBoundary(tab);
    writePieces(tab, pieces, index + 1, done);
    return;
  }
  if (!piece) {
    writePieces(tab, pieces, index + 1, done);
    return;
  }
  tab.term.write(piece, () => writePieces(tab, pieces, index + 1, done));
}

function freezeCurrentPage(tab) {
  if (!tab || tab.pages.length === 0) return;
  const index = tab.pages.length - 1;
  const page = tab.pages[index];
  if (page.frozenHtml) return;

  const buffer = tab.term.buffer.active;
  page.frozenHtml =
    buffer.type === 'alternate' ? renderViewport(tab) : renderPageHtml(tab, index);

  if (tab.viewIndex === index) {
    els.pageContent.innerHTML = page.frozenHtml;
  }
  updatePager(tab);
}

/* ---------------- 历史页渲染 ---------------- */

function renderPageHtml(tab, index) {
  const page = tab.pages[index];
  if (!page) return '<div class="page-empty">这一页还没有内容</div>';
  if (page.frozenHtml) return page.frozenHtml;

  const buffer = tab.term.buffer.active;
  if (!page.marker || page.marker.isDisposed) {
    return '<div class="page-empty">该页内容已超出缓存范围</div>';
  }

  const startY = page.marker.line;
  const next = tab.pages[index + 1];
  const endY =
    next && next.marker && !next.marker.isDisposed
      ? next.marker.line - 1
      : buffer.baseY + buffer.cursorY;

  return renderRange(buffer, startY, Math.max(startY, endY));
}

function renderViewport(tab) {
  const buffer = tab.term.buffer.active;
  const top = buffer.viewportY;
  return renderRange(buffer, top, top + tab.term.rows - 1);
}

function renderRange(buffer, startY, endY) {
  const rows = [];

  for (let y = startY; y <= endY; y += 1) {
    const line = buffer.getLine(y);
    if (!line) continue;
    const text = line.translateToString(true);
    const html = lineToHtml(line);

    if (line.isWrapped && rows.length > 0) {
      const previous = rows[rows.length - 1];
      previous.html += html;
      previous.empty = previous.empty && text.trim() === '';
    } else {
      rows.push({ html, empty: text.trim() === '' });
    }
  }

  while (rows.length > 1 && rows[rows.length - 1].empty) rows.pop();
  if (rows.length === 0) return '<div class="page-line"></div>';

  return rows
    .map((row) => `<div class="page-line">${row.html || '&#8203;'}</div>`)
    .join('');
}

function lineToHtml(line) {
  const parts = [];
  let lastSignificant = -1;

  for (let x = 0; x < line.length; x += 1) {
    const cell = line.getCell(x);
    if (!cell) break;
    const width = cell.getWidth();
    if (width === 0) continue;

    parts.push(cellToHtml(cell));
    const chars = cell.getChars();
    if ((chars && chars.trim() !== '') || !cell.isBgDefault()) {
      lastSignificant = parts.length - 1;
    }

    if (width === 2) x += 1;
  }

  return parts.slice(0, lastSignificant + 1).join('');
}

function cellToHtml(cell) {
  if (cell.isInvisible()) return '';

  const text = escapeHtml(cell.getChars() || ' ');
  let fg = colorOf(cell, true);
  let bg = colorOf(cell, false);

  if (cell.isInverse()) {
    const nextFg = bg === null ? THEME.background : bg;
    const nextBg = fg === null ? THEME.foreground : fg;
    fg = nextFg;
    bg = nextBg;
  }

  const styles = [];
  if (fg !== null) styles.push(`color:${fg}`);
  if (bg !== null) styles.push(`background:${bg}`);
  if (cell.isBold()) styles.push('font-weight:600');
  if (cell.isItalic()) styles.push('font-style:italic');
  if (cell.isUnderline()) styles.push('text-decoration:underline');
  if (cell.isDim()) styles.push('opacity:.65');

  return styles.length > 0 ? `<span style="${styles.join(';')}">${text}</span>` : text;
}

function colorOf(cell, isForeground) {
  const isDefault = isForeground ? cell.isFgDefault() : cell.isBgDefault();
  if (isDefault) return null;

  const isRgb = isForeground ? cell.isFgRGB() : cell.isBgRGB();
  const isPalette = isForeground ? cell.isFgPalette() : cell.isBgPalette();
  const value = isForeground ? cell.getFgColor() : cell.getBgColor();

  if (isRgb) return `#${value.toString(16).padStart(6, '0')}`;
  if (isPalette) return paletteColor(value);
  return null;
}

function paletteColor(index) {
  if (index < 16) return ANSI16[index];
  if (index < 232) {
    const n = index - 16;
    const r = Math.floor(n / 36);
    const g = Math.floor((n % 36) / 6);
    const b = n % 6;
    const channel = (v) => (v === 0 ? 0 : 55 + v * 40);
    return `rgb(${channel(r)},${channel(g)},${channel(b)})`;
  }
  const level = 8 + (index - 232) * 10;
  return `rgb(${level},${level},${level})`;
}

function escapeHtml(value) {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/* ---------------- 视图切换 ---------------- */

function showHistory(tab, index) {
  tab.viewIndex = index;
  els.pageLayer.hidden = false;
  els.liveLayer.style.visibility = 'hidden';
  els.pageContent.innerHTML = renderPageHtml(tab, index);
  els.pageLayer.scrollTop = 0;
  tab.term.blur();
  updatePager(tab);
}

function showLive(tab) {
  tab.viewIndex = -1;
  els.pageLayer.hidden = true;
  els.liveLayer.style.visibility = 'visible';
  safeFit(tab);
  tab.term.focus();
  updatePager(tab);
}

function goPrev(tab) {
  if (!tab || tab.pages.length < 2) return;
  const index = tab.viewIndex === -1 ? tab.pages.length - 2 : Math.max(0, tab.viewIndex - 1);
  showHistory(tab, index);
}

function goNext(tab) {
  if (!tab || tab.viewIndex === -1) return;
  const next = tab.viewIndex + 1;
  if (next >= tab.pages.length - 1) showLive(tab);
  else showHistory(tab, next);
}

/* ---------------- 状态栏与尺寸 ---------------- */

function updatePager(tab) {
  if (!tab || tab !== activeTab()) return;
  const total = Math.max(1, tab.pages.length);
  const current = tab.viewIndex === -1 ? total : tab.viewIndex + 1;
  els.pageIndicator.textContent = `第 ${current} / ${total} 页`;
  els.prevPage.disabled = tab.viewIndex === -1 ? tab.pages.length < 2 : tab.viewIndex <= 0;
  els.nextPage.disabled = tab.viewIndex === -1;
}

function updateStatus() {
  const tab = activeTab();
  if (!tab) {
    els.statusShell.textContent = '-';
    els.statusIntegration.textContent = '-';
    els.statusIntegration.className = '';
    els.statusSize.textContent = '-';
    return;
  }
  els.statusShell.textContent = tab.shellName;
  els.statusIntegration.textContent = tab.integration ? '集成已生效' : '集成降级';
  els.statusIntegration.className = tab.integration ? 'ok' : 'fallback';
  els.statusSize.textContent = `${tab.term.cols}×${tab.term.rows}`;
}

function safeFit(tab) {
  if (!tab || tab.host.style.display === 'none') return;
  try {
    tab.fit.fit();
  } catch {
    return;
  }
  window.ishell.resize(tab.id, tab.term.cols, tab.term.rows);
  updateStatus();
}

function fitActive() {
  const tab = activeTab();
  if (tab && tab.viewIndex === -1) safeFit(tab);
}

/* ---------------- 事件绑定 ---------------- */

window.ishell.onData(({ id, data }) => {
  const tab = tabs.get(id);
  if (!tab) return;

  if (tab.fallbackArmed) {
    clearTimeout(tab.fallbackTimer);
    tab.fallbackTimer = setTimeout(() => {
      tab.fallbackArmed = false;
      addBoundary(tab);
    }, FALLBACK_IDLE_MS);
  }

  tab.writeChain = tab.writeChain
    .then(() => processChunk(tab, data))
    .catch((error) => console.error('[iShell] 写入失败', error));
});

window.ishell.onExit(({ id, exitCode }) => {
  const tab = tabs.get(id);
  if (!tab) return;
  tab.exited = true;
  tab.term.write(`\r\n\x1b[90m[iShell] 会话已结束（退出码 ${exitCode}）\x1b[0m\r\n`);
});

window.addEventListener(
  'keydown',
  (event) => {
    const tab = activeTab();
    if (!tab) return;
    const mod = event.ctrlKey || event.metaKey;
    const key = event.key.toLowerCase();
    const take = () => {
      event.preventDefault();
      event.stopPropagation();
    };

    if (mod && !event.shiftKey && key === 't') {
      take();
      createTab();
      return;
    }

    if (mod && !event.shiftKey && key === 'w') {
      take();
      closeTab(tab.id);
      return;
    }

    if (mod && event.key === 'Tab') {
      take();
      cycleTab(event.shiftKey ? -1 : 1);
      return;
    }

    if (mod && event.shiftKey && key === 'e') {
      take();
      freezeCurrentPage(tab);
      return;
    }

    if (event.key === 'PageUp' || event.key === 'PageDown') {
      if (tab.term.buffer.active.type === 'alternate') return;
      take();
      if (event.key === 'PageUp') goPrev(tab);
      else goNext(tab);
      return;
    }

    if (mod && !event.shiftKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
      take();
      if (event.key === 'ArrowUp') goPrev(tab);
      else goNext(tab);
      return;
    }

    if (event.key === 'Escape' && tab.viewIndex !== -1) {
      take();
      showLive(tab);
    }
  },
  true
);

window.addEventListener('resize', () => requestAnimationFrame(fitActive));

if (typeof ResizeObserver === 'function') {
  const observer = new ResizeObserver(() => requestAnimationFrame(fitActive));
  observer.observe(els.workspace);
}

els.newTab.addEventListener('click', () => createTab());
els.prevPage.addEventListener('click', () => goPrev(activeTab()));
els.nextPage.addEventListener('click', () => goNext(activeTab()));

createTab();
