const DEFAULT_URLS = {
  openai: 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com/v1',
};
const MODEL_PLACEHOLDERS = {
  openai: 'gpt-4o-mini',
  anthropic: 'claude-sonnet-4-5',
};
const TOOL_LABELS = {
  wish_plan: '方案规划',
  wish_build: '构建板子',
  board_inspect: '查看板子',
  board_check: '复验校验',
  board_export: '导出制造文件',
};
const RULE_LABELS = {
  'netlist-equivalent': '网表一致性',
  connectivity: '电路连通性',
  'drc-zero': 'PCB DRC 零违规',
  'sch-drc-zero': '原理图 DRC 零违规',
  bom: 'BOM 完整性',
};
const TOOL_ICONS = {
  wish_plan: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M5 6h14M5 12h9M5 18h11"/></svg>',
  wish_build: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 8l8-4 8 4-8 4-8-4z"/><path d="M4 16l8 4 8-4M4 12l8 4 8-4"/></svg>',
  board_inspect: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="6"/><path d="M20 20l-4-4"/></svg>',
  board_check: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M5 12l4 4L19 6"/></svg>',
  board_export: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 4v11M7 11l5 5 5-5M5 20h14"/></svg>',
};

const state = {
  status: null,
  config: null,
  onboardingMode: 'onboarding',
  messages: [],
  sessionId: null,
  running: false,
  currentAssistant: null,
  board: null,
  boardBust: Date.now(),
  lastExport: null,
  exportRunning: false,
  sse: null,
  sseReady: null,
};

const $ = (id) => document.getElementById(id);

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}

function svgMarkup(html) {
  const wrap = document.createElement('span');
  wrap.innerHTML = html;
  return wrap.firstElementChild;
}

/* ---------- 引导 / 模型配置 ---------- */

function showOnboarding(mode) {
  state.onboardingMode = mode;
  const overlay = $('onboarding');
  overlay.classList.remove('hidden');
  $('config-cancel-btn').classList.toggle('hidden', mode !== 'settings');
  $('config-submit-btn').textContent = mode === 'settings' ? '保存设置' : '开始使用';
  const cfg = state.config;
  const format = cfg?.format === 'anthropic' ? 'anthropic' : 'openai';
  setFormat(format, false);
  $('base-url-input').value = cfg?.baseURL ?? DEFAULT_URLS[format];
  $('model-input').value = cfg?.model ?? '';
  $('api-key-input').value = '';
  $('api-key-input').type = 'password';
  $('api-key-input').placeholder = cfg?.hasApiKey ? '已保存，留空保持不变' : '输入你的 API Key';
  $('key-hint').textContent = cfg?.hasApiKey
    ? '已保存 API Key；留空将保持不变，仅保存在本机。'
    : '仅保存在本机，不会上传到其他服务。';
  hideConfigError();
  if (state.status?.easyeda) renderEasyedaStatus(state.status.easyeda);
  else if (mode === 'onboarding') refreshEasyeda('detecting');
}

function refreshEasyeda(initial) {
  if (easyedaDetecting) return;
  easyedaDetecting = true;
  renderEasyedaStatus({ detecting: true });
  fetch('/api/status')
    .then(res => res.json())
    .then(data => {
      state.status = data;
      renderEasyedaStatus(data.easyeda);
    })
    .catch(() => renderEasyedaStatus({ detected: false, reason: '检测请求失败' }))
    .finally(() => { easyedaDetecting = false; });
}

function hideOnboarding() {
  $('onboarding').classList.add('hidden');
}

let easyedaDetecting = false;


function renderEasyedaStatus(info) {
  const box = $('easyeda-status');
  box.replaceChildren();
  const dot = el('span', 'env-dot');
  const text = el('div', 'env-text');
  const main = el('div', 'env-main');
  const detail = el('div', 'env-detail');
  text.append(main, detail);
  box.append(dot);
  box.append(text);
  if (!info || info.detecting) {
    dot.classList.add('waiting');
    main.textContent = '正在检测嘉立创EDA专业版…';
    detail.textContent = '需要本机已安装桌面客户端 4.1.70 及以上版本';
    return;
  }
  if (info.detected || info.ok) {
    dot.classList.add('ok');
    main.textContent = `已检测到嘉立创EDA专业版${info.version ? ` ${info.version}` : ''}`;
    detail.textContent = `程序：${info.bin ?? 'lceda-pro'} · 就绪`;
    return;
  }
  dot.classList.add('bad');
  main.textContent = '未检测到嘉立创EDA专业版';
  detail.textContent = '请安装桌面客户端 4.1.70 及以上版本，并确认 lceda-pro 在命令行可用。';
}

function setFormat(format, autoFillUrl = true) {
  const prev = document.querySelector('.seg-btn.active')?.dataset.format;
  for (const btn of document.querySelectorAll('.seg-btn')) {
    const active = btn.dataset.format === format;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-checked', String(active));
  }
  const urlInput = $('base-url-input');
  if (autoFillUrl) {
    const current = urlInput.value.trim();
    if (!current || current === DEFAULT_URLS[prev] || current === DEFAULT_URLS.openai || current === DEFAULT_URLS.anthropic) {
      urlInput.value = DEFAULT_URLS[format];
    }
  }
  urlInput.placeholder = DEFAULT_URLS[format];
  $('model-input').placeholder = MODEL_PLACEHOLDERS[format];
}

function showConfigError(msg) {
  const box = $('config-error');
  box.textContent = msg;
  box.classList.remove('hidden');
}
function hideConfigError() {
  $('config-error').classList.add('hidden');
}

async function submitConfig(evt) {
  evt.preventDefault();
  hideConfigError();
  const format = document.querySelector('.seg-btn.active')?.dataset.format ?? 'openai';
  const payload = {
    format,
    baseURL: $('base-url-input').value.trim(),
    apiKey: $('api-key-input').value.trim(),
    model: $('model-input').value.trim(),
  };
  const btn = $('config-submit-btn');
  btn.disabled = true;
  try {
    const res = await fetch('/api/config', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({ ok: false, error: '保存失败，请稍后重试。' }));
    if (!res.ok || !data.ok) {
      showConfigError(data.error || '保存失败，请检查配置。');
      return;
    }
    state.config = data.config;
    state.status = { ...(state.status ?? {}), onboardingRequired: false, config: data.config };
    hideOnboarding();
    showApp();
    applyStatusChrome();
    renderAll();
    renderBoard();
    if (!state.sse) {
      connectSse();
      fetchBoard();
    }
  } catch {
    showConfigError('无法连接到本机服务，请稍后重试。');
  } finally {
    btn.disabled = false;
  }
}

/* ---------- 主界面 ---------- */

function showApp() {
  $('app').classList.remove('hidden');
}

function applyStatusChrome() {
  const cfg = state.config;
  if (cfg) {
    $('model-format-tag').textContent = cfg.format === 'anthropic' ? 'Anthropic 兼容' : 'OpenAI 兼容';
    $('model-name').textContent = cfg.model || '未配置模型';
    $('model-badge').title = `${cfg.format === 'anthropic' ? 'Anthropic 兼容' : 'OpenAI 兼容'} · ${cfg.baseURL}`;
  } else {
    $('model-format-tag').textContent = '未配置';
    $('model-name').textContent = '未配置模型';
  }
  updateRunState();
}

function updateRunState() {
  const badge = $('run-state');
  const text = $('run-state-text');
  badge.classList.toggle('running', state.running);
  text.textContent = state.running ? '执行中' : '就绪';
  const input = $('chat-input');
  const send = $('send-btn');
  input.disabled = state.running;
  send.disabled = state.running;
  send.classList.toggle('running', state.running);
  const label = send.querySelector('.send-label');
  label.textContent = state.running ? '生成' : '发送';
}

function setRunning(value) {
  state.running = value;
  updateRunState();
}

function renderMessages() {
  const box = $('messages');
  box.replaceChildren();
  if (state.messages.length === 0) {
    const empty = el('div', 'empty-chat');
    empty.append(svgMarkup(`<svg viewBox="0 0 120 80" width="120" height="80" fill="none">
      <rect x="10" y="18" width="100" height="46" rx="10" stroke="#c9bda8" stroke-width="1.6" stroke-dasharray="5 5"/>
      <path d="M28 42h18l6-10 8 20 7-12h25" stroke="#d95b26" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>
      <circle cx="28" cy="42" r="3" fill="#15263a"/><circle cx="92" cy="40" r="3" fill="#1f7a6d"/>
    </svg>`));
    empty.append(el('h3', '', '说一句话，开始你的硬件许愿'));
    empty.append(el('p', '', '例如「做一个 USB-C 充电 555 呼吸灯板」。助手会规划方案、生成原理图与 PCB，并在右侧看板呈现预览与校验结果。'));
    box.append(empty);
    return;
  }
  for (const item of state.messages) {
    box.append(renderItem(item));
  }
  box.scrollTop = box.scrollHeight;
}

function renderItem(item) {
  if (item.type === 'user') {
    const row = el('div', 'msg-row user');
    row.append(el('div', 'bubble', item.text));
    return row;
  }
  if (item.type === 'assistant') {
    const row = el('div', 'msg-row assistant');
    const avatar = el('span', 'msg-avatar');
    avatar.innerHTML = '<svg viewBox="0 0 40 40" width="28" height="28"><rect x="2" y="2" width="36" height="36" rx="10" fill="#15263a"/><path d="M10 22.5c2.6-6.4 5.2-9.6 7.8-9.6 3.9 0 5.2 8.3 9.2 8.3 1.4 0 2.4-1.2 3.1-3.6" stroke="#f4efe6" stroke-width="2.2" stroke-linecap="round" fill="none"/><circle cx="10" cy="22.5" r="2" fill="#d95b26"/><circle cx="30.1" cy="17.6" r="2" fill="#2aa198"/></svg>';
    const bubble = el('div', 'bubble' + (item.streaming ? ' streaming' : ''), item.text);
    row.append(avatar, bubble);
    item._bubble = bubble;
    return row;
  }
  if (item.type === 'tool') {
    const card = el('div', 'tool-card' + (item.status === 'error' ? ' error' : ''));
    const head = el('div', 'tool-head');
    const icon = el('span', 'tool-icon');
    icon.innerHTML = TOOL_ICONS[item.name] ?? TOOL_ICONS.wish_plan;
    head.append(icon, el('span', '', TOOL_LABELS[item.name] ?? item.name));
    const status = el('span', `tool-status ${item.status}`);
    if (item.status === 'running') {
      status.append(el('span', 'spinner'), document.createTextNode('进行中'));
    } else if (item.status === 'done') {
      status.textContent = '已完成';
    } else {
      status.textContent = '失败';
    }
    head.append(status);
    card.append(head);
    if (item.argsText) card.append(el('div', 'tool-args', item.argsText));
    if (item.summary) card.append(el('div', 'tool-summary', item.summary));
    item._card = card;
    item._status = status;
    item._summary = item.summary;
    return card;
  }
  if (item.type === 'error') {
    return el('div', 'error-banner', item.message);
  }
  return el('div', '');
}

function scrollMessages() {
  const box = $('messages');
  box.scrollTop = box.scrollHeight;
}

function formatArgs(name, argsRaw) {
  if (!argsRaw) return '';
  try {
    const args = typeof argsRaw === 'string' ? JSON.parse(argsRaw) : argsRaw;
    if (name === 'wish_plan' && args.request) return `需求：${String(args.request).slice(0, 120)}`;
    if (args.planId) return `planId：${args.planId}`;
    const text = JSON.stringify(args);
    return text.length > 140 ? `${text.slice(0, 140)}…` : text;
  } catch {
    return String(argsRaw).slice(0, 140);
  }
}

function handleEvent(evt) {
  if (!evt || !evt.kind) return;
  if (evt.sessionId && state.sessionId && evt.sessionId !== state.sessionId) return;
  if (evt.sessionId && !state.sessionId) state.sessionId = evt.sessionId;
  switch (evt.kind) {
    case 'user': {
      state.messages.push({ type: 'user', text: evt.text });
      renderAll();
      break;
    }
    case 'delta': {
      if (!state.currentAssistant) {
        const item = { type: 'assistant', text: '', streaming: true };
        state.messages.push(item);
        state.currentAssistant = item;
        const empty = $('messages').querySelector('.empty-chat');
        if (empty) {
          renderAll();
        } else {
          $('messages').append(renderItem(item));
        }
      }
      state.currentAssistant.text += evt.text;
      if (state.currentAssistant._bubble) {
        state.currentAssistant._bubble.textContent = state.currentAssistant.text;
      }
      scrollMessages();
      break;
    }
    case 'assistant': {
      const item = state.currentAssistant;
      if (item && item.streaming) {
        if (evt.text) item.text = evt.text;
        item.streaming = false;
        state.currentAssistant = null;
        if (item._bubble) {
          item._bubble.textContent = item.text;
          item._bubble.classList.remove('streaming');
        }
      } else if (evt.text) {
        state.messages.push({ type: 'assistant', text: evt.text, streaming: false });
        renderAll();
      }
      if (evt.toolCalls?.length) {
        for (const call of evt.toolCalls) {
          if (!state.messages.some(m => m.type === 'tool' && m.callId === call.callId)) {
            state.messages.push({ type: 'tool', callId: call.callId, name: call.name, argsText: formatArgs(call.name, call.arguments), status: 'running', summary: '' });
          }
        }
        renderAll();
      }
      break;
    }
    case 'tool-call': {
      const item = { type: 'tool', callId: evt.callId, name: evt.name, argsText: formatArgs(evt.name, evt.arguments), status: 'running', summary: '' };
      state.messages.push(item);
      const empty = $('messages').querySelector('.empty-chat');
      if (empty) renderAll();
      else { $('messages').append(renderItem(item)); scrollMessages(); }
      break;
    }
    case 'tool-result': {
      const item = state.messages.find(m => m.type === 'tool' && m.callId === evt.callId);
      if (item) {
        item.status = evt.isError ? 'error' : 'done';
        item.summary = evt.summary || '';
        if (item._card) {
          item._card.classList.toggle('error', item.status === 'error');
          item._status.className = `tool-status ${item.status}`;
          item._status.textContent = item.status === 'done' ? '已完成' : '失败';
          if (item.summary) {
            let sum = item._card.querySelector('.tool-summary');
            if (!sum) {
              sum = el('div', 'tool-summary');
              item._card.append(sum);
            }
            sum.textContent = item.summary;
          }
        }
        if (/wish_build|board_export/.test(item.name)) fetchBoard();
        scrollMessages();
      }
      break;
    }
    case 'turn-end': {
      if (state.currentAssistant) {
        state.currentAssistant.streaming = false;
        if (state.currentAssistant._bubble) state.currentAssistant._bubble.classList.remove('streaming');
        state.currentAssistant = null;
      }
      setRunning(false);
      fetchBoard();
      break;
    }
    case 'error': {
      state.messages.push({ type: 'error', message: evt.message });
      if (state.currentAssistant) {
        state.currentAssistant.streaming = false;
        state.currentAssistant = null;
      }
      setRunning(false);
      renderAll();
      break;
    }
    case 'status': {
      setRunning(evt.status === 'running');
      break;
    }
    default:
      break;
  }
}

function renderAll() {
  renderMessages();
  const chips = $('quick-chips');
  chips.classList.toggle('hidden', state.messages.length > 0);
}

/* ---------- SSE ---------- */

function connectSse() {
  const source = new EventSource('/api/events');
  state.sse = source;
  let resolveReady;
  state.sseReady = new Promise((r) => { resolveReady = r; });
  source.onopen = () => { resolveReady?.(); };
  source.addEventListener('snapshot', (e) => {
    let data;
    try { data = JSON.parse(e.data); } catch { return; }
    state.sessionId = data.sessionId ?? null;
    state.running = Boolean(data.running);
    state.messages = [];
    state.currentAssistant = null;
    for (const evt of data.messages ?? []) replayEvent(evt);
    updateRunState();
    renderAll();
  });
  source.addEventListener('message', (e) => {
    let data;
    try { data = JSON.parse(e.data); } catch { return; }
    handleEvent(data);
  });
  source.addEventListener('board', () => { fetchBoard(); });
  source.onerror = () => {
    if (!$('run-state')?.classList.contains('running')) {
      $('run-state-text').textContent = '连接重试中';
    }
  };
}

function replayEvent(evt) {
  if (!evt || !evt.kind) return;
  switch (evt.kind) {
    case 'user':
      state.messages.push({ type: 'user', text: evt.text });
      break;
    case 'delta': {
      if (!state.currentAssistant) {
        const item = { type: 'assistant', text: '', streaming: true };
        state.messages.push(item);
        state.currentAssistant = item;
      }
      state.currentAssistant.text += evt.text;
      break;
    }
    case 'assistant':
      if (state.currentAssistant && state.currentAssistant.streaming) {
        if (evt.text) state.currentAssistant.text = evt.text;
        state.currentAssistant.streaming = false;
        state.currentAssistant = null;
      } else if (evt.text) {
        state.messages.push({ type: 'assistant', text: evt.text, streaming: false });
      }
      break;
    case 'tool-call': {
      if (!state.messages.some(m => m.type === 'tool' && m.callId === evt.callId)) {
        state.messages.push({ type: 'tool', callId: evt.callId, name: evt.name, argsText: formatArgs(evt.name, evt.arguments), status: 'running', summary: '' });
      }
      break;
    }
    case 'tool-result': {
      const item = state.messages.find(m => m.type === 'tool' && m.callId === evt.callId);
      if (item) {
        item.status = evt.isError ? 'error' : 'done';
        item.summary = evt.summary || '';
      }
      break;
    }
    case 'error':
      state.messages.push({ type: 'error', message: evt.message });
      break;
    case 'turn-end':
      if (state.currentAssistant) {
        state.currentAssistant.streaming = false;
        state.currentAssistant = null;
      }
      break;
    default:
      break;
  }
}

/* ---------- 对话发送 ---------- */

async function sendChat(textArg) {
  const input = $('chat-input');
  const text = (textArg ?? input.value).trim();
  if (!text || state.running) return;
  try {
    const res = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: state.sessionId ?? undefined, text }),
    });
    const data = await res.json().catch(() => ({ ok: false, error: '发送失败，请稍后重试。' }));
    if (!res.ok || !data.ok) {
      state.messages.push({ type: 'error', message: data.error || '发送失败，请稍后重试。' });
      renderAll();
      return;
    }
    state.sessionId = data.sessionId;
    input.value = '';
    autoResize();
    setRunning(true);
  } catch {
    state.messages.push({ type: 'error', message: '无法连接到本机服务，请稍后重试。' });
    renderAll();
  }
}

function autoResize() {
  const input = $('chat-input');
  input.style.height = 'auto';
  input.style.height = `${Math.min(input.scrollHeight, 140)}px`;
}

/* ---------- 板子看板 ---------- */

async function fetchBoard() {
  try {
    const res = await fetch('/api/board');
    const data = await res.json();
    if (data.ok) {
      state.board = data.board;
      state.boardBust = Date.now();
      renderBoard();
    }
  } catch { /* ignore */ }
}

function renderBoard() {
  const box = $('board-content');
  box.replaceChildren();
  $('board-subtitle').textContent = '原理图 / PCB 预览与校验';
  if (!state.board) {
    const empty = el('div', 'board-empty');
    empty.append(svgMarkup(`<svg viewBox="0 0 160 120" width="150" height="112" fill="none">
      <rect x="24" y="20" width="112" height="80" rx="12" fill="#fffdf8" stroke="#d9cfbd" stroke-width="1.6"/>
      <rect x="40" y="38" width="30" height="18" rx="4" fill="#e9e1d2"/>
      <rect x="82" y="36" width="36" height="42" rx="5" stroke="#1f7a6d" stroke-width="1.6" stroke-dasharray="4 4"/>
      <circle cx="55" cy="47" r="3" fill="#d95b26"/>
      <path d="M70 47h12M70 58h28M70 68h22" stroke="#c9bda8" stroke-width="1.6" stroke-linecap="round"/>
      <circle cx="100" cy="87" r="10" fill="#fbe7db"/>
      <path d="M100 82v10M95 87h10" stroke="#d95b26" stroke-width="1.8" stroke-linecap="round"/>
    </svg>`));
    empty.append(el('h3', '', '还没有板子'));
    empty.append(el('p', '', '在左侧说一句话开始许愿。构建完成后，这里会显示原理图、PCB 预览、校验清单与制造文件导出。'));
    box.append(empty);
    return;
  }
  const b = state.board;
  const bust = `t=${state.boardBust}`;
  const statusCard = el('div', 'card');
  const row = el('div', 'board-status-row');
  const pill = el('span', `pill ${b.ok ? 'ok' : 'bad'}`);
  pill.textContent = b.ok ? '构建通过' : '构建未通过';
  row.append(pill, el('span', 'board-plan-id', b.planId));
  statusCard.append(row);
  if (b.generatedAt) {
    const meta = el('div', 'field-hint', `生成时间：${new Date(b.generatedAt).toLocaleString('zh-CN')}`);
    meta.style.marginTop = '6px';
    statusCard.append(meta);
  }
  box.append(statusCard);

  for (const [title, sub, url, caption] of [
    ['原理图', 'sch-sheet.png', `${b.artifacts.schPng}&${bust}`, '原理图预览'],
    ['PCB', 'pcb-board.png', `${b.artifacts.pcbPng}&${bust}`, 'PCB 预览'],
  ]) {
    const card = el('div', 'card preview-card');
    const head = el('div', 'preview-title');
    head.append(el('span', '', title), el('span', '', sub));
    card.append(head);
    const wrap = el('div', 'preview-img-wrap');
    const img = document.createElement('img');
    img.src = url;
    img.alt = caption;
    img.loading = 'lazy';
    img.addEventListener('error', () => {
      wrap.replaceChildren(el('div', 'img-missing', `${title}预览暂不可用`));
    });
    img.addEventListener('click', () => openLightbox(img.src, caption));
    wrap.append(img);
    card.append(wrap);
    box.append(card);
  }

  if (b.generated) {
    const card = el('div', 'card');
    card.append(el('h3', 'section-title', '生成统计'));
    const grid = el('div', 'stats-grid');
    for (const [label, value] of [
      ['器件', b.generated.components],
      ['走线', b.generated.lines],
      ['过孔', b.generated.vias],
    ]) {
      const item = el('div', 'stat-item');
      item.append(el('div', 'stat-value', String(value ?? 0)), el('div', 'stat-label', label));
      grid.append(item);
    }
    card.append(grid);
    box.append(card);
  }

  const checksCard = el('div', 'card');
  checksCard.append(el('h3', 'section-title', `校验清单（${b.checks.length} 项）`));
  const list = el('div', 'check-list');
  for (const c of b.checks) {
    const rowEl = el('div', 'check-row');
    const badge = el('span', `check-badge ${c.ok ? 'ok' : 'bad'}`, c.ok ? '✓' : '!');
    const nameWrap = el('div', 'check-name');
    nameWrap.append(el('div', '', RULE_LABELS[c.ruleId] ?? c.ruleId));
    if (!c.ok && c.violations?.length) {
      for (const v of c.violations.slice(0, 2)) nameWrap.append(el('span', 'check-violation', v));
    }
    rowEl.append(badge, nameWrap, el('span', 'check-total', `${c.total} 条`));
    list.append(rowEl);
  }
  if (b.checks.length === 0) list.append(el('div', 'field-hint', '暂无校验结果'));
  checksCard.append(list);
  const bom = el('div', 'bom-links');
  bom.style.marginTop = '10px';
  for (const [label, url] of [
    ['原理图 BOM', `${b.artifacts.schBom}&${bust}`],
    ['PCB BOM', `${b.artifacts.pcbBom}&${bust}`],
  ]) {
    const a = el('a', 'bom-link', label);
    a.href = url;
    a.download = '';
    bom.append(a);
  }
  checksCard.append(bom);
  box.append(checksCard);

  const exportCard = el('div', 'card');
  exportCard.append(el('h3', 'section-title', '工程与导出'));
  const pathRow = el('div', 'project-path');
  const pathInput = document.createElement('input');
  pathInput.readOnly = true;
  pathInput.value = b.projectPath;
  pathInput.title = b.projectPath;
  const copyBtn = el('button', 'btn btn-small', '复制');
  copyBtn.type = 'button';
  copyBtn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(b.projectPath);
      copyBtn.textContent = '已复制';
    } catch {
      pathInput.select();
      try { document.execCommand('copy'); copyBtn.textContent = '已复制'; } catch { copyBtn.textContent = '复制失败'; }
    }
    setTimeout(() => { copyBtn.textContent = '复制'; }, 1500);
  });
  pathRow.append(pathInput, copyBtn);
  exportCard.append(pathRow);

  const exportRow = el('div', 'btn-export-row');
  const exportBtn = el('button', 'btn btn-primary', state.exportRunning ? '导出中…' : '导出制造文件');
  exportBtn.type = 'button';
  exportBtn.disabled = state.exportRunning;
  if (state.exportRunning) exportBtn.prepend(el('span', 'spinner'));
  exportBtn.addEventListener('click', runExport);
  exportRow.append(exportBtn);
  if (b.exports) {
    exportRow.append(el('span', 'pill neutral', `已导出 ${b.exports.fileCount} 个文件`));
  }
  exportCard.append(exportRow);
  if (b.exports?.dir) {
    exportCard.append(el('div', 'export-result', `导出目录：${b.exports.dir}`));
  }
  if (state.lastExport) {
    const res = el('div', `export-result${state.lastExport.ok ? '' : ' error'}`);
    res.textContent = state.lastExport.text;
    if (state.lastExport.dir) res.append(el('span', 'mono', state.lastExport.dir));
    exportCard.append(res);
  }
  box.append(exportCard);
}

async function runExport() {
  if (state.exportRunning) return;
  state.exportRunning = true;
  state.lastExport = null;
  renderBoard();
  try {
    const res = await fetch('/api/export', { method: 'POST' });
    const data = await res.json().catch(() => ({ ok: false, error: '导出失败，请稍后重试。' }));
    if (data.ok) {
      const boardRes = await fetch('/api/board');
      const boardData = await boardRes.json();
      if (boardData.ok && boardData.board) state.board = boardData.board;
      state.boardBust = Date.now();
      const count = state.board?.exports?.fileCount;
      state.lastExport = {
        ok: true,
        text: count ? `导出完成，共 ${count} 个制造文件。` : '导出完成。',
        dir: data.dir,
      };
    } else {
      state.lastExport = { ok: false, text: data.error || '导出失败。', dir: data.dir ?? '' };
    }
  } catch {
    state.lastExport = { ok: false, text: '无法连接到本机服务，导出未完成。' };
  } finally {
    state.exportRunning = false;
    renderBoard();
  }
}

function openLightbox(src, caption) {
  $('lightbox-img').src = src;
  $('lightbox-caption').textContent = caption;
  $('lightbox').classList.remove('hidden');
}
function closeLightbox() {
  $('lightbox').classList.add('hidden');
  $('lightbox-img').removeAttribute('src');
}

/* ---------- 事件绑定与启动 ---------- */

function bindEvents() {
  $('config-form').addEventListener('submit', submitConfig);
  for (const btn of document.querySelectorAll('.seg-btn')) {
    btn.addEventListener('click', () => setFormat(btn.dataset.format, true));
  }
  $('toggle-key-btn').addEventListener('click', () => {
    const input = $('api-key-input');
    input.type = input.type === 'password' ? 'text' : 'password';
  });
  $('config-cancel-btn').addEventListener('click', hideOnboarding);
  $('redetect-btn').addEventListener('click', () => refreshEasyeda());
  $('open-settings-btn').addEventListener('click', () => showOnboarding('settings'));
  $('new-design-btn').addEventListener('click', () => {
    state.sessionId = null;
    state.messages = [];
    state.currentAssistant = null;
    state.board = null;
    state.lastExport = null;
    renderAll();
    renderBoard();
    $('chat-input').focus();
  });
  $('send-btn').addEventListener('click', () => sendChat());
  $('chat-input').addEventListener('input', autoResize);
  $('chat-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      sendChat();
    }
  });
  for (const chip of document.querySelectorAll('.chip')) {
    chip.addEventListener('click', () => {
      $('chat-input').value = chip.dataset.text ?? '';
      autoResize();
      sendChat();
    });
  }
  $('refresh-board-btn').addEventListener('click', () => {
    state.boardBust = Date.now();
    fetchBoard();
  });
  $('lightbox-close').addEventListener('click', closeLightbox);
  $('lightbox').addEventListener('click', (e) => {
    if (e.target === $('lightbox')) closeLightbox();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeLightbox();
  });
}

async function boot() {
  bindEvents();
  try {
    const res = await fetch('/api/status');
    state.status = await res.json();
  } catch {
    state.status = { ok: false, onboardingRequired: true, config: null, easyeda: { detected: false, reason: '无法连接本机服务' } };
  }
  state.config = state.status.config ?? null;
  if (state.status.onboardingRequired || !state.config) {
    showOnboarding('onboarding');
  } else {
    hideOnboarding();
    showApp();
    applyStatusChrome();
    renderAll();
    renderBoard();
    connectSse();
    fetchBoard();
  }
  if (!state.sse && state.status.stub) {
    connectSse();
  }
  const demo = new URLSearchParams(location.search).get('demo') === '1';
  if (demo && state.config && state.status.stub) {
    await Promise.race([state.sseReady ?? Promise.resolve(), new Promise(r => setTimeout(r, 1500))]);
    sendChat('做一个 USB-C 充电 555 呼吸灯板');
  }
}

boot();
