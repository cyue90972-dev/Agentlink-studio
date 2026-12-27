/* AgentLink Studio renderer — dependency-free vanilla ESM UI. */

const viewRoot = document.getElementById('view-root');
const mainScroll = viewRoot;
const modalRoot = document.getElementById('modal-layer');
const toastStack = document.getElementById('toast-stack');
const runDrawer = document.getElementById('run-drawer');
const drawerLayer = document.getElementById('drawer-layer');
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const clamp = (n, a, b) => Math.min(b, Math.max(a, n));
const v5 = (name, cls = '') => `<svg class="icon ${cls}" aria-hidden="true"><use href="#i-${name}"/></svg>`;

const state = {
  boot: null,
  view: 'dashboard',
  project: null,
  projectError: null,
  projectSeq: 0,
  tree: null,
  runs: {},
  drawerOpen: false,
  drawerPkg: null,
  busy: new Set(),
  modalCleanup: null,
  bootLoading: true,
  motionLogState: null,
  filter: 'all',
  sort: 'recent',
  theme: 'light',
  wsTab: 'board',
  scopeMapQuery: '',
  drawerLogFilter: 'all',
  deckMode: true,
  collapsedCards: new Set(),
  drawerTickTimer: null,
  reduced: false,
  commandOpen: false,
  commandIndex: 0,
  commandItems: [],
  statusSnapshots: new Map(),
};

const ICONS = {
  grid: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1.03 1.56V21a2 2 0 1 1-4 0v-.09A1.7 1.7 0 0 0 9 19.34a1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.7 1.7 0 0 0 4.64 15a1.7 1.7 0 0 0-1.56-1.03H3a2 2 0 1 1 0-4h.09A1.7 1.7 0 0 0 4.66 9a1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.7 1.7 0 0 0 9 4.64h.08A1.7 1.7 0 0 0 10.11 3.08V3a2 2 0 1 1 4 0v.09a1.7 1.7 0 0 0 1.03 1.56 1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.7 1.7 0 0 0-.34 1.87v.08a1.7 1.7 0 0 0 1.56 1.03H21a2 2 0 1 1 0 4h-.09a1.7 1.7 0 0 0-1.56 1.03z"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  arrowLeft: '<path d="M19 12H5M12 19l-7-7 7-7"/>',
  arrowRight: '<path d="M5 12h14M12 5l7 7-7 7"/>',
  refresh: '<path d="M21 12a9 9 0 0 0-15-6L3 9M3 3v6h6"/><path d="M3 12a9 9 0 0 0 15 6l3-3M21 21v-6h-6"/>',
  users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  file: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  checkCircle: '<circle cx="12" cy="12" r="9"/><path d="m8.5 12.2 2.4 2.4 4.8-5.2"/>',
  copy: '<rect x="8" y="8" width="14" height="14" rx="2"/><path d="M4 16V4a2 2 0 0 1 2-2h12"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
  edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>',
  trash: '<path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v6M14 11v6"/>',
  bot: '<rect x="4" y="8" width="16" height="12" rx="3"/><path d="M12 4v4M8 14h.01M16 14h.01M9 17h6"/>',
  terminal: '<path d="m4 17 6-5-6-5M12 19h8"/>',
  gitBranch: '<circle cx="6" cy="5" r="2"/><circle cx="6" cy="19" r="2"/><circle cx="18" cy="9" r="2"/><path d="M6 7v10M18 11a6 6 0 0 1-6 6H6"/>',
  gitMerge: '<circle cx="18" cy="18" r="2"/><circle cx="6" cy="6" r="2"/><path d="M6 8v8a2 2 0 0 0 2 2h8M14 4l4 4-4 4"/>',
  gitCommit: '<circle cx="12" cy="12" r="3"/><path d="M3 12h6M15 12h6"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  lock: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
  cloud: '<path d="M17.5 19H9a7 7 0 1 1 6.7-9h1.8a4.5 4.5 0 1 1 0 9z"/>',
  play: '<path d="m7 4 13 8-13 8z"/>',
  send: '<path d="m22 2-7 20-4-9-9-4z"/><path d="M22 2 11 13"/>',
  more: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
  layers: '<path d="m12 2 9 5-9 5-9-5z"/><path d="m3 12 9 5 9-5M3 17l9 5 9-5"/>',
  sparkles: '<path d="m12 3 1.9 4.6L18.5 9.5l-4.6 1.9L12 16l-1.9-4.6L5.5 9.5l4.6-1.9z"/><path d="m19 15 .8 1.9 1.9.8-1.9.8L19 20.5l-.8-1.9-1.9-.8 1.9-.8z"/>',
  alert: '<path d="M10.3 3.7 1.9 18a2 2 0 0 0 1.7 3h16.8a2 2 0 0 0 1.7-3L13.7 3.7a2 2 0 0 0-3.4 0z"/><path d="M12 9v4M12 17h.01"/>',
  external: '<path d="M15 3h6v6M10 14 21 3M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
  wrench: '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94z"/>',
};

function icon(name, size = 18) {
  const inner = ICONS[name];
  if (!inner) return '';
  return `<svg class="icon" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`;
}

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}
function cssEsc(value) {
  const s = String(value ?? '');
  return typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(s) : s.replace(/["\\]/g, '\\$&');
}
function shortSha(value) { return String(value ?? '').slice(0, 7); }
function shorten(text, n = 100) { const s = String(text ?? ''); return s.length > n ? `${s.slice(0, n - 1)}…` : s; }
function timeAgo(iso) {
  const d = Date.parse(iso); if (!d) return '';
  const diff = Math.max(0, Date.now() - d);
  if (diff < 60_000) return '刚刚';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  const date = new Date(d); return `${date.getMonth() + 1} 月 ${date.getDate()} 日`;
}
function clockTime(ms) {
  try { return new Date(ms).toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' }); }
  catch { return ''; }
}
function basenameOfPath(p) { return String(p ?? '').split(/[\\/]/).filter(Boolean).pop() || '项目'; }
function initialsOf(name) {
  const s = String(name ?? '').trim();
  if (!s) return '?';
  const words = s.split(/\s+/).filter(Boolean);
  if (words.length >= 2) return `${[...words[0]][0]}${[...words[words.length - 1]][0]}`.toUpperCase();
  return [...s].slice(0, 2).join('').toUpperCase();
}
const AVATAR_PALETTE = [
  ['#f0a153', '#e76858'], ['#5a86ed', '#3e63d6'], ['#35b59a', '#158d82'],
  ['#9879ef', '#6d52d7'], ['#dd739c', '#be4b7b'], ['#d5a03c', '#ac7419'],
];
function gradientFor(name) {
  let h = 0; for (const ch of String(name ?? 'A')) h = (h * 31 + ch.codePointAt(0)) >>> 0;
  const pair = AVATAR_PALETTE[h % AVATAR_PALETTE.length];
  return `linear-gradient(135deg, ${pair[0]}, ${pair[1]})`;
}
function avatarHtml(name, cls = 'owner-dot') {
  return `<span class="${cls}" style="background:${gradientFor(name)}">${esc(initialsOf(name))}</span>`;
}
function localHubUrl(url) {
  try { const u = new URL(url); return ['127.0.0.1', 'localhost', '::1'].includes(u.hostname); } catch { return false; }
}

function toast(message, type = 'info', ttl = 4200) {
  const node = document.createElement('div');
  const tone = type === 'error' ? 'warn' : (type === 'success' ? 'success' : 'info');
  node.className = 'toast';
  node.dataset.tone = tone;
  node.innerHTML = `<span class="toast-icon" aria-hidden="true">${tone === 'success' ? '✓' : (tone === 'warn' ? '!' : 'i')}</span><span class="toast-copy">${esc(message)}</span>`;
  toastStack.appendChild(node);
  setTimeout(() => {
    node.classList.add('is-out');
    setTimeout(() => node.remove(), 220);
  }, ttl);
}

const reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
function prefersReducedMotion() { return reducedMotionQuery.matches; }

async function api(method, payload = {}) {
  const result = await window.studio.call(method, payload);
  if (!result?.ok) {
    const error = new Error(result?.error?.message || '操作失败');
    error.code = result?.error?.code || 'ERROR';
    error.details = result?.error?.details;
    error.status = result?.error?.status;
    throw error;
  }
  return result.data;
}

function errorLabel(error) {
  if (!error) return '未知错误';
  if (error.code === 'REVISION_CONFLICT') {
    return '多人并发编辑冲突：项目范围清单刚被其他协作者更新，请关闭弹窗刷新项目后再保存。[REVISION_CONFLICT]';
  }
  if (error.code === 'PROJECT_ONLINE_LIMIT_REACHED') {
    return '当前项目同时在线处理任务人数已达上限（最多 5 人），请等待其他成员完成或下线后再试。[PROJECT_ONLINE_LIMIT_REACHED]';
  }
  if (error.code === 'USER_PROJECT_LIMIT_REACHED') {
    return `你的个人可创建项目数已达服务器配额上限（你仍可通过邀请码加入其他人的项目）。[USER_PROJECT_LIMIT_REACHED]`;
  }
  if (error.code === 'HUB_PROJECT_LIMIT_REACHED') {
    return '当前 Hub 服务器总项目数已达容量上限，请联系服主清理旧项目或扩容。[HUB_PROJECT_LIMIT_REACHED]';
  }
  if (error.code === 'HUB_USER_LIMIT_REACHED') {
    return '当前 Hub 服务器注册账号数已达容量上限，请联系服主处理。[HUB_USER_LIMIT_REACHED]';
  }
  if (error.code === 'DISK_SPACE_LOW') {
    return 'Hub 服务器剩余磁盘空间低于安全阈值，已暂停新建项目与代码推送以保护服务器，请联系服主清理空间。[DISK_SPACE_LOW]';
  }
  if (error.code === 'RATE_LIMITED') {
    return '当前操作或注册过于频繁，已触发服务器防刷限流，请稍后再试。[RATE_LIMITED]';
  }
  if (error.code === 'REGISTRATION_REQUIRES_INVITE') {
    return '当前 Hub 为仅邀请注册模式：请用已有账号登录，或使用项目邀请码加入。[REGISTRATION_REQUIRES_INVITE]';
  }
  return error.code && error.code !== 'ERROR' ? `${error.message} [${error.code}]` : error.message;
}

/* -------------------------- sidebar & boot -------------------------- */

function renderSidebar() {
  const boot = state.boot;
  const agentEl = document.getElementById('agent-status');
  const hubEl = document.getElementById('hub-status');
  if (!boot) {
    if (agentEl) agentEl.innerHTML = '<div class="tele-name">正在检查…</div>';
    if (hubEl) hubEl.innerHTML = '<div class="tele-name">正在连接…</div>';
    return;
  }
  const { profile, hub, agent } = boot;
  const sideVerEl = document.getElementById('side-version-value');
  if (sideVerEl && boot.version) sideVerEl.textContent = String(boot.version);
  const name = profile?.name || '我';
  const avatar = document.querySelector('.side-user .avatar');
  if (avatar) { avatar.textContent = initialsOf(name); avatar.style.background = gradientFor(name); avatar.title = name; }
  const userName = document.querySelector('.side-user-copy b');
  if (userName) userName.textContent = name;
  const userRole = document.querySelector('.side-user-copy span');
  if (userRole) userRole.textContent = '本机身份';
  const agentName = agent?.label || '本机 Agent';
  const agentWord = agent?.available ? (agent.harnessId === 'dsh' ? '已就绪' : '已检测到') : '未就绪';
  const harnesses = boot.harnesses || [];
  const activeHarnessId = boot.harness || profile?.harness || 'dsh';
  const quickSelectHtml = harnesses.length
    ? `<select class="tele-harness-select" id="sidebar-harness-select" aria-label="快捷切换本机 Harness" title="快捷切换本机执行 Harness">${harnesses.map((h) => `<option value="${esc(h.id)}" ${h.id === activeHarnessId ? 'selected' : ''}>${esc(h.name)}${h.available ? '' : ' (未检测)'}</option>`).join('')}</select>`
    : '';
  if (agentEl) agentEl.innerHTML = `<div class="tele-row"><span class="tele-label"><i class="pulse-dot"></i>LOCAL AGENT</span><span class="tele-state ${agent?.available ? 'good' : 'warn'}">${agent?.available ? 'READY' : 'WAIT'}</span></div><div class="tele-name" title="${esc(agent?.message || '')}">${esc(agentName)} ${agentWord}</div>${quickSelectHtml}`;
  const hubConnected = hub?.connected === true;
  if (hubEl) hubEl.innerHTML = `<div class="tele-row"><span class="tele-label"><i class="pulse-dot cyan"></i>HUB UPLINK</span><span class="tele-state ${hubConnected ? 'good' : 'warn'}">${hubConnected ? 'STABLE' : 'OFFLINE'}</span></div><div class="tele-name" title="${esc(hub?.url || hub?.error?.message || '')}"><span>${esc(String(hub?.url || 'Hub 未连接').replace(/^https?:\/\//, ''))}</span><span class="mono tele-latency">${hubConnected ? 'ONLINE' : 'OFFLINE'}</span></div>`;

  // V7 Sidebar: workspace folder bar + Antigravity-style Project -> My Tasks tree
  const projects = boot.projects || [];
  const countEl = document.getElementById('nav-project-count');
  if (countEl) countEl.textContent = String(projects.length);
  const totalRunning = projects.reduce((sum, p) => sum + (Number(p.states?.claimed) || 0), 0);
  const runBadge = document.getElementById('nav-running-badge');
  if (runBadge) {
    runBadge.textContent = `${totalRunning} RUN`;
    runBadge.classList.toggle('hidden', totalRunning === 0);
  }
  const sideList = document.getElementById('sidebar-projects');
  if (sideList) {
    const wsRoot = profile?.workspaceRoot || '';
    const wsLabel = wsRoot ? basenameOfPath(wsRoot) : '默认目录（点击换盘/新建）';
    const wsBar = `<button class="side-ws-bar" type="button" data-action="pick-workspace-root" title="任务制作存放目录：${esc(wsRoot || boot.defaultWorkspacesDir || '默认 C 盘数据目录')}（点击切换或新建文件夹）">${icon('folder', 12)}<span>${esc(wsLabel)}</span></button>`;

    const tasksByProject = new Map();
    const pushTask = (pid, item) => {
      if (!tasksByProject.has(pid)) tasksByProject.set(pid, new Map());
      tasksByProject.get(pid).set(item.packageId, item);
    };
    for (const r of (boot.sidebarTasks || [])) {
      pushTask(r.projectId, {
        projectId: r.projectId, packageId: r.packageId,
        title: r.title || r.packageId, status: r.status || 'running',
        workspace: r.workspace || '', startedAt: r.startedAt || '',
      });
    }
    for (const r of Object.values(state.runs || {})) {
      if (!r?.projectId || !r?.packageId) continue;
      pushTask(r.projectId, {
        projectId: r.projectId, packageId: r.packageId,
        title: r.title || findPackage(r.packageId)?.title || r.packageId,
        status: r.status || 'running', workspace: r.workspace || '', startedAt: r.startedAt || '',
      });
    }
    if (state.project?.id && Array.isArray(state.project.packages)) {
      const meId = state.project.viewerMemberId;
      for (const pkg of state.project.packages) {
        const isMine = pkg.owner === meId || pkg.lease?.memberId === meId || Boolean(state.runs[`${state.project.id}:${pkg.id}`]);
        if (!isMine) continue;
        const localRun = state.runs[`${state.project.id}:${pkg.id}`];
        const status = localRun?.status || (pkg.state === 'integrated' ? 'integrated' : (pkg.state === 'submitted' ? 'success' : (pkg.state === 'claimed' ? 'running' : 'idle')));
        pushTask(state.project.id, {
          projectId: state.project.id, packageId: pkg.id,
          title: pkg.title || pkg.id, status,
          workspace: localRun?.workspace || '', startedAt: localRun?.startedAt || '',
        });
      }
    }

    const shortTaskStatus = (s) => ({
      starting: { cls: 'is-running', text: '准备中' },
      running: { cls: 'is-running', text: 'RUN' },
      verifying: { cls: 'is-running', text: '验收中' },
      success: { cls: 'is-success', text: '已提交' },
      integrated: { cls: 'is-success', text: '已集成' },
      failed: { cls: 'is-error', text: '失败' },
      timed_out: { cls: 'is-error', text: '超时' },
      cancelled: { cls: '', text: '已取消' },
      idle: { cls: '', text: '待认领' },
    }[s] || { cls: '', text: '' });

    const sorted = projects.slice().sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
    const groupsHtml = sorted.length
      ? sorted.map((p) => {
          const st = v5ProjectStats(p);
          const isActive = state.view === 'project' && state.project?.id === p.id;
          const myTasks = tasksByProject.has(p.id) ? [...tasksByProject.get(p.id).values()] : [];
          const tasksHtml = myTasks.length
            ? `<div class="side-prj-tasks">${myTasks.slice(0, 8).map((t) => {
                const badge = shortTaskStatus(t.status);
                const selected = state.drawerOpen && state.project?.id === p.id && state.drawerPkg === t.packageId;
                return `<button class="side-task-item ${selected ? 'is-selected' : ''}" type="button" data-action="open-sidebar-task" data-project-id="${esc(p.id)}" data-package-id="${esc(t.packageId)}" title="${esc(t.title)}${t.workspace ? `\n目录：${t.workspace}` : ''}"><span class="side-task-dot ${badge.cls}"></span><span class="side-task-title">${esc(t.title)}</span><span class="side-task-meta">${esc(badge.text)}</span></button>`;
              }).join('')}</div>`
            : '';
          return `<div class="side-prj-group">
            <button class="side-prj-item ${isActive ? 'is-active' : ''}" type="button" data-action="open-project" data-id="${esc(p.id)}" title="${esc(p.name)}"><span class="side-prj-ico">${icon('folder', 12)}</span><span class="side-prj-name">${esc(p.name)}</span><span class="side-prj-stat ${st.running ? 'is-running' : ''}">${st.integrated}/${st.total}</span></button>
            ${tasksHtml}
          </div>`;
        }).join('')
      : '<div class="side-prj-empty">暂无项目</div>';
    sideList.innerHTML = wsBar + groupsHtml;
  }
  syncHeroFieldNodes();
  ensureAutoReconnect();
}

let autoReconnectTimer = null;
function ensureAutoReconnect() {
  const disconnected = state.boot?.hub?.connected === false && state.boot?.hub?.reachable !== true;
  if (!disconnected) {
    if (autoReconnectTimer) { clearInterval(autoReconnectTimer); autoReconnectTimer = null; }
    return;
  }
  if (autoReconnectTimer) return;
  autoReconnectTimer = setInterval(async () => {
    if (document.hidden) return;
    try {
      const next = await api('bootstrap');
      if (next?.hub?.connected) {
        state.boot = next;
        clearInterval(autoReconnectTimer);
        autoReconnectTimer = null;
        renderSidebar();
        renderView();
        toast('Hub 连接已自动恢复。', 'success', 2600);
      }
    } catch { /* retry next tick */ }
  }, 8000);
}

function syncHeroFieldNodes() {
  if (!state.boot || !Array.isArray(field?.nodes)) return;
  const { profile, agent, hub, projects } = state.boot;
  const userTag = initialsOf(profile?.name || '我');
  const harnessTag = String(agent?.harnessId || profile?.harness || 'dsh').toUpperCase();
  const runningCount = (projects || []).reduce((sum, p) => sum + (Number(p.states?.claimed) || 0), 0);
  field.nodes[0].label = `${harnessTag} / AGENT`;
  field.nodes[0].sub = agent?.available ? 'READY' : 'WAIT';
  field.nodes[1].label = `${userTag} / YOU`;
  field.nodes[1].sub = hub?.connected ? 'LINKED' : 'OFFLINE';
  field.nodes[2].label = `HUB / ${(projects || []).length} PRJ`;
  field.nodes[2].sub = hub?.connected ? 'ONLINE' : 'WAIT';
  field.nodes[3].label = runningCount > 0 ? `${runningCount} ACTIVE` : 'GATEWAY';
  field.nodes[3].sub = runningCount > 0 ? 'RUNNING' : 'STANDBY';
}

function renderBootSkeleton() {
  document.body.classList.add('is-booting');
  let node = document.getElementById('boot-loading');
  if (node) node.remove();
  node = document.createElement('div');
  node.id = 'boot-loading';
  node.className = 'view-loading';
  node.innerHTML = `
    <div class="skeleton" style="height:24px;width:220px"></div>
    <div class="skeleton" style="height:42px;width:68%"></div>
    <div class="skeleton" style="height:14px;width:47%"></div>
    <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin-top:12px">
      ${'<div class="skeleton" style="height:52px"></div>'.repeat(4)}
    </div>
    <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:16px;margin-top:12px">
      ${'<div class="skeleton" style="height:180px"></div>'.repeat(3)}
    </div>
  `;
  viewRoot.appendChild(node);
}

async function bootApp() {
  state.bootLoading = true; state.error = null; state.boot = null; state.view = 'dashboard'; state.project = null;
  renderBootSkeleton(); renderSidebar();
  try {
    const boot = await api('bootstrap');
    state.boot = boot;
    state.bootLoading = false;
    state.error = null;
    renderSidebar();
    renderView();
  } catch (error) {
    state.bootLoading = false;
    state.error = error;
    renderSidebar();
    renderView();
  }
}

async function refreshBootSilently() {
  try { state.boot = await api('bootstrap'); renderSidebar(); }
  catch { /* keep the old view; the caller's own toast already reported */ }
}

function renderHubBanner(boot) {
  if (boot.hub?.connected !== false) return '';
  const local = localHubUrl(boot.hub?.url || boot.profile?.hubUrl || '');
  const reachable = boot.hub?.reachable === true;
  const title = reachable ? 'Hub 已连通，但账号访问受限' : '暂时连不上 Hub 联络点';
  const detail = boot.hub?.error ? errorLabel(boot.hub.error) : '请检查地址或网络。';
  return `<div class="hub-banner">
    <span style="width:34px;height:34px;border-radius:10px;background:#f7e4bb;display:grid;place-items:center;color:#9a6914;flex:none">${icon('alert', 18)}</span>
    <div style="min-width:0"><strong>${esc(title)}</strong><p>${esc(detail)}</p></div>
    <div class="banner-actions">
      ${local ? `<button class="btn ghost small" type="button" data-action="start-local-hub">${icon('play', 13)} 启动本机 Hub</button>` : ''}
      <button class="btn ghost small" type="button" data-action="retry-boot">${icon('refresh', 13)} 重试连接</button>
    </div>
  </div>`;
}

/* -------------------------- dashboard -------------------------- */

const ROLE_LABELS = { owner: '负责人', admin: '管理员', reviewer: '审阅者', member: '成员', viewer: '只读' };
const ROLE_HELP = {
  owner: '项目负责人：全部权限，可转让负责人',
  admin: '管理员：可管理工作包、成员与邀请，并集成提交',
  reviewer: '审阅者：只读，可集成已提交的工作包',
  member: '成员：可新建/申请、认领并提交工作包',
  viewer: '只读：只能查看项目',
};
function roleLabel(role) { return ROLE_LABELS[role] || '成员'; }
function roleHelp(role) { return ROLE_HELP[role] || '项目成员'; }
function manageableRolesFor(project, member) {
  if (member.isYou || member.role === 'owner') return [];
  if (project.viewerRole === 'owner') return ['admin', 'reviewer', 'member', 'viewer'];
  if (project.viewerRole === 'admin' && !['owner', 'admin'].includes(member.role)) return ['reviewer', 'member', 'viewer'];
  return [];
}
function canRemoveProjectMember(project, member) {
  if (member.isYou || member.role === 'owner') return false;
  if (project.viewerRole === 'owner') return true;
  return project.viewerRole === 'admin' && !['owner', 'admin'].includes(member.role);
}
function canManageInvitation(project, member) {
  if (member.isYou || member.role === 'owner') return false;
  if (project.viewerRole === 'owner') return true;
  return project.viewerRole === 'admin' && !['owner', 'admin'].includes(member.role);
}

function roleShort(role) { return ({ owner: 'OWNER', admin: 'ADMIN', reviewer: 'REVIEWER', viewer: 'VIEWER' })[role] || 'MEMBER'; }

function v5ProjectStats(project) {
  const total = Number(project.packages) || 0;
  const integrated = Number(project.states?.integrated) || 0;
  const running = Number(project.states?.claimed) || 0;
  return { total, integrated, running, pending: Math.max(0, total - integrated), pct: total ? Math.round((integrated / total) * 100) : 0 };
}

function projectCard(project, index = 0, stableIndex = index) {
  const st = v5ProjectStats(project);
  const filled = st.total === 0 ? 0 : (st.integrated === st.total ? 5 : Math.max(1, Math.round((st.integrated / st.total) * 5)));
  const bars = Array.from({ length: 5 }, (_, i) => '<i class="' + (i < filled ? 'on' : '') + '" style="--i:' + i + '"></i>').join('');
  const idx = String(stableIndex + 1).padStart(3, '0');
  const accent = ['#f5cb45', '#57d8ca', '#f29267'][stableIndex % 3];
  const role = project.role || 'member';
  const tags = [`工作包 ${st.total}`, `${project.members} 位成员`, roleLabel(role)]
    .map((t, i) => `<span class="tag ${i === 0 ? 'solid' : ''}">${esc(t)}</span>`).join('');
  const name = state.boot?.profile?.name || '我';
  return `<article class="project-card ${index === 0 && state.filter === 'all' ? 'is-featured' : ''}" role="button" tabindex="0" data-action="open-project" data-id="${esc(project.id)}" data-project="${esc(project.id)}" style="--accent:${accent};--i:${index}" aria-label="打开项目 ${esc(project.name)}">
    <span class="project-bracket tl" aria-hidden="true"></span><span class="project-bracket tr" aria-hidden="true"></span><span class="project-bracket bl" aria-hidden="true"></span><span class="project-bracket br" aria-hidden="true"></span>
    <span class="project-watermark mono" aria-hidden="true">${idx}</span>
    <div class="project-top"><span class="project-code"><b>PRJ-${idx}</b><i>/</i><span>${project.state === 'ready' ? 'READY' : 'UPLOADING'}</span></span><span class="role-chip ${role === 'owner' ? 'owner' : 'member'}">${roleShort(role)}</span></div>
    <h3 class="project-name">${esc(project.name)}</h3>
    <p class="project-desc">${esc(project.description || '还没有项目描述。')}</p>
    <div class="project-tags">${tags}</div>
    <div class="project-progress">
      <span class="progress-label">PACKAGES <b>${String(st.integrated).padStart(2, '0')} / ${String(st.total).padStart(2, '0')}</b> INTEGRATED</span>
      <span class="progress-pct">${st.pct}%</span>
      <div class="progress-bar" role="img" aria-label="已集成 ${st.integrated} / ${st.total} 个工作包">${bars}</div>
    </div>
    <div class="project-foot">
      <div class="project-members"><span class="avatar" style="background:${gradientFor(name)}">${esc(initialsOf(name))}</span><span class="project-more">${project.members} MEMBERS</span></div>
      <span class="project-updated">${esc(timeAgo(project.updatedAt))}</span>
      <span class="project-open">打开档案 ${v5('arrow-up-right')}</span>
    </div>
  </article>`;
}

let dashboardStatRaf = 0;
function renderDashboard() {
  const boot = state.boot; if (!boot) return;
  const bannerHost = document.getElementById('hub-banner-host');
  if (bannerHost) bannerHost.innerHTML = renderHubBanner(boot);
  const projects = boot.projects || [];
  const stats = { projects: projects.length, total: 0, running: 0, integrated: 0 };
  for (const p of projects) { const st = v5ProjectStats(p); stats.total += st.total; stats.running += st.running; stats.integrated += st.integrated; }
  const nodes = [...document.querySelectorAll('#view-dashboard [data-stat]')];
  const small = [...document.querySelectorAll('#view-dashboard [data-stat="total-small"]')];
  const writeStats = (mult = 1) => {
    for (const el of nodes) {
      const v = stats[el.dataset.stat];
      if (v !== undefined) el.textContent = String(Math.round((el.dataset.stat === 'total-small' ? stats.total : v) * mult)).padStart(2, '0');
    }
    for (const el of small) el.textContent = String(Math.round(stats.total * mult));
  };
  if (dashboardStatRaf) cancelAnimationFrame(dashboardStatRaf);
  if (prefersReducedMotion() || state.reduced) writeStats(1);
  else {
    writeStats(0);
    const started = performance.now();
    const tick = (now) => {
      const p = Math.min(1, (now - started) / 760);
      writeStats(1 - (1 - p) ** 3);
      if (p < 1) dashboardStatRaf = requestAnimationFrame(tick); else { dashboardStatRaf = 0; writeStats(1); }
    };
    dashboardStatRaf = requestAnimationFrame(tick);
  }

  const sortLabels = { recent: '最近更新', progress: '集成进度', name: '项目名称' };
  const sortBtn = document.getElementById('btn-sort-projects');
  if (sortBtn) sortBtn.innerHTML = `${sortLabels[state.sort] || '最近更新'} <svg class="icon"><use href="#i-chevron-down"/></svg>`;

  const grid = document.getElementById('project-grid');
  if (grid) {
    const stableIndexMap = new Map(projects.map((p, idx) => [p.id, idx]));
    let list = projects.slice();
    if (state.filter === 'owned') list = list.filter((p) => p.role === 'owner' || p.role === 'admin');
    if (state.filter === 'active') list = list.filter((p) => v5ProjectStats(p).total > v5ProjectStats(p).integrated);
    if (state.sort === 'recent') list.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
    else if (state.sort === 'progress') list.sort((a, b) => v5ProjectStats(b).pct - v5ProjectStats(a).pct);
    else if (state.sort === 'name') list.sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'zh-CN'));
    grid.classList.toggle('is-filtered', state.filter !== 'all');
    grid.classList.toggle('is-many', list.length > 3);
    grid.dataset.count = String(list.length);
    grid.innerHTML = list.length
      ? list.map((p, i) => projectCard(p, i, stableIndexMap.get(p.id) ?? i)).join('')
      : `<div class="project-empty">${projects.length ? '没有符合当前筛选条件的项目。' : '还没有项目。上传第一个协同项目，或使用邀请码加入队友的项目。'}<br>${projects.length ? '<button class="btn btn-ghost btn-sm" type="button" data-filter="all" style="margin-top:9px">显示全部项目</button>' : ''}</div>`;
    document.querySelectorAll('#view-dashboard .filter-tab').forEach((tab) => {
      const active = tab.dataset.filter === state.filter;
      tab.classList.toggle('is-active', active);
      tab.setAttribute('aria-selected', String(active));
    });
  }

  const logItems = document.getElementById('dash-log-items');
  if (logItems) {
    const recent = projects.slice().sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt))).slice(0, 3);
    logItems.innerHTML = recent.length ? recent.map((p) => {
      const st = v5ProjectStats(p);
      const tone = st.total && st.integrated === st.total ? 'good' : 'info';
      return `<div class="log-item" data-tone="${tone}"><span class="log-dot" aria-hidden="true"></span><div class="log-body"><p class="log-text"><strong>${esc(p.name)}</strong> · 已集成 ${st.integrated}/${st.total} 个工作包 · ${esc(roleLabel(p.role))}</p><span class="log-time">${esc(timeAgo(p.updatedAt))}</span></div></div>`;
    }).join('') : '<div class="log-empty">暂无传输记录</div>';
  }
  const crumb = document.getElementById('top-crumb'); if (crumb) crumb.textContent = '协同总览';
  const topIndex = document.getElementById('top-index'); if (topIndex) topIndex.textContent = '01';
}

/* -------------------------- project view -------------------------- */

function memberById(project, id) { return project.members.find((m) => m.id === id) || null; }
function memberName(project, id) { return memberById(project, id)?.name || id || '任何成员'; }

function describeEvent(event) {
  const who = event.actorName ? `<strong>${esc(event.actorName)}</strong> ` : '';
  switch (event.type) {
    case 'project.created': return `${who}创建了协作项目`;
    case 'project.uploaded': return `${who}把初始代码上传到了 Hub`;
    case 'member.invited': return `${who}邀请了 <strong>${esc(event.name)}</strong>`;
    case 'member.joined': return `<strong>${esc(event.name)}</strong> 加入了项目`;
    case 'member.role_changed': return `${who}把 <strong>${esc(event.name)}</strong> 的角色改为${esc(roleLabel(event.toRole))}`;
    case 'member.removed': return `${who}把 <strong>${esc(event.name)}</strong> 移出了项目`;
    case 'member.left': return `<strong>${esc(event.name)}</strong> 退出了项目`;
    case 'member.ownership_transferred': return `${who}把项目负责人转让给了 <strong>${esc(event.toName)}</strong>`;
    case 'package.created': return `${who}创建了工作包 <strong>${esc(event.title || event.packageId)}</strong>`;
    case 'package.updated': return `${who}调整了 <strong>${esc(event.packageId)}</strong> 的范围`;
    case 'package.deleted': return `${who}删除了工作包 <strong>${esc(event.packageId)}</strong>`;
    case 'lease.claimed': return `${who}认领了 <strong>${esc(event.packageId)}</strong>（第 ${event.generation} 代租约）`;
    case 'lease.expired': return `工作包 <strong>${esc(event.packageId)}</strong> 的租约已过期，可重新认领`;
    case 'lease.released': return `${who}释放了 <strong>${esc(event.packageId)}</strong>`;
    case 'package.submitted': return `${who}提交了 <strong>${esc(event.packageId)}</strong> · ${shortSha(event.commit)}`;
    case 'package.integrated': return `${who}把 <strong>${esc(event.packageId)}</strong> 集成到了集成分支`;
    default: return `${who}${esc(event.type)}`;
  }
}

function renderOriginCard(origin, project) {
  if (!origin) return '';
  let statusClass = ''; let statusText = '';
  if (!origin.exists) { statusClass = 'bad'; statusText = '本地路径暂时不可访问'; }
  else if (origin.clean === false) { statusClass = 'bad'; statusText = '本地有未提交改动，暂不能自动回传'; }
  else if (origin.currentBranch !== origin.branch) { statusClass = 'bad'; statusText = `当前在 ${origin.currentBranch || '未知分支'}，上传时是 ${origin.branch}`; }
  else if (origin.upToDate) { statusClass = 'good'; statusText = '本地已与 Hub 集成结果一致'; }
  else { statusText = 'Hub 集成结果已更新，可以回传本地'; statusClass = ''; }
  const disabled = !origin.exists ? ' disabled' : '';
  const syncLabel = origin.upToDate && origin.exists ? '已是最新' : '同步回本地';
  return `<div class="origin-card">
    <div class="origin-icon">${icon('folder', 18)}</div>
    <div class="origin-main">
      <div class="origin-kicker">UPLOADER · 上传者的本地项目</div>
      <div class="origin-path" title="${esc(origin.path)}">${esc(origin.path)}</div>
      <div class="origin-meta">
        <span>${icon('gitBranch', 12)} ${esc(origin.branch)}</span>
        <span class="pill ${statusClass === 'good' ? 'green' : (statusClass === 'bad' ? 'amber' : 'blue')}">${esc(statusText)}</span>
      </div>
    </div>
    <div class="origin-actions">
      <button class="icon-btn" type="button" title="在文件管理器中打开" data-action="show-origin" style="color:#6d7d97;background:#eef2fa">${icon('external', 15)}</button>
      <button class="btn ghost small" type="button" data-action="sync-origin"${disabled}>${icon('refresh', 14)} ${syncLabel}</button>
    </div>
  </div>`;
}

function memberAvatarV5(project, memberId, extra = '') {
  const member = memberById(project, memberId);
  if (!member) return `<span class="avatar ${extra}" aria-hidden="true">?</span>`;
  return `<span class="avatar ${extra}" style="background:${gradientFor(member.name)};color:#fff" title="${esc(member.name)}" aria-hidden="true">${esc(initialsOf(member.name))}</span>`;
}
function harnessLabel(id) {
  const harness = state.boot?.harnesses?.find((item) => item.id === id);
  return harness?.name || (id === 'dsh' ? 'DSH Agent Bridge' : id || '默认 Harness');
}

function taskCard(project, pkg) {
  const me = project.viewerMemberId;
  const permissions = project.permissions || {};
  const canClaim = permissions.claim ?? true;
  const canManagePackages = permissions.managePackages ?? project.canManage;
  const canCreatePackage = permissions.createPackage ?? canManagePackages;
  const canIntegrate = permissions.integrate ?? project.canManage;
  const run = state.runs[`${project.id}:${pkg.id}`];
  const isActiveRun = run && ['starting', 'running', 'verifying'].includes(run.status);
  const isCancellable = run && (['starting', 'running'].includes(run.status) || (run.status === 'verifying' && !run.submitting));
  const isAbortedRun = run && ['failed', 'cancelled', 'timed_out'].includes(run.status);
  const ownerId = pkg.owner;
  const owner = memberById(project, ownerId);
  const canEdit = canManagePackages && pkg.state === 'idle';
  const dependsOn = pkg.dependsOn || [];
  const unmetDependencies = pkg.unmetDependencies || [];
  const writeChips = (pkg.write || []).map((scope) => {
    const isDir = scope.endsWith('/');
    return `<span class="scope-chip ${isDir ? 'dir' : 'file'}" title="${esc(scope)}">${icon(isDir ? 'folder' : 'file', 10)}${esc(scope)}</span>`;
  }).join('');
  const depChips = dependsOn.map((depId) => {
    const dep = project.packages.find((p) => p.id === depId);
    const ok = !unmetDependencies.includes(depId);
    return `<span class="scope-chip ${ok ? 'file' : 'dir'}" title="${esc(`${dep?.title || depId} · ${ok ? '已集成' : '尚未集成'}`)}">${ok ? '✓' : '等待'} #${esc(depId)}</span>`;
  }).join('');
  const harnessId = pkg.harness || state.boot?.harness || 'dsh';
  const harnessName = harnessLabel(harnessId);
  const acceptText = (pkg.acceptance || [])[0] || '未配置自动验收';
  let actions = '';
  let notes = '';
  const mk = (action, text, tone = 'ghost', iconName = 'terminal') => `<button class="task-action ${tone}" type="button" data-action="${action}" data-id="${esc(pkg.id)}" data-package="${esc(pkg.id)}">${icon(iconName, 12)} ${text}</button>`;

  if (pkg.state === 'idle') {
    if (unmetDependencies.length) {
      notes = `<p class="task-note warn">等待依赖工作包集成后才能认领：${unmetDependencies.map((id) => `#${esc(id)}`).join('、')}</p>`;
      if (run && ['cancelled', 'timed_out', 'released', 'failed'].includes(run.status)) actions = mk('view-run', '上次运行日志');
    } else if (!canClaim) {
      notes = `<p class="task-note">当前角色（${esc(roleLabel(project.viewerRole))}）不能认领工作包。</p>`;
    } else if (ownerId && ownerId !== me) {
      notes = `<p class="task-note">等待 ${esc(owner?.name || ownerId)} 认领</p>`;
    } else {
      if (!state.boot?.agent?.available) notes = `<p class="task-note">${esc(state.boot?.agent?.label || '本机 Harness')} 当前不可用：${esc(shorten(state.boot?.agent?.message || '', 90))}</p>`;
      actions = mk('run-task', '认领并派发', 'primary', 'play');
      if (run && ['cancelled', 'timed_out', 'released', 'failed'].includes(run.status)) actions += mk('view-run', '上次运行日志');
    }
  } else if (pkg.state === 'claimed') {
    const lease = pkg.lease || {};
    const mins = Math.max(0, Math.ceil((Date.parse(lease.expiresAt) - Date.now()) / 60000));
    if (isActiveRun) {
      notes = `<p class="task-note">${icon('bot', 12)} 本机 Agent 正在你的电脑上推进…</p>`;
      actions = mk('view-run', '查看 Agent 日志');
      if (isCancellable) actions += mk('cancel-task', '取消任务', 'ghost', 'x');
    } else if (isAbortedRun) {
      const prefix = run.status === 'cancelled' ? '任务已取消' : (run.status === 'timed_out' ? '任务已超时' : '本机执行失败');
      notes = `<p class="task-note bad">${prefix}：${esc(shorten(run.error?.message || '未知错误', 110))}</p>`;
      actions = mk('retry-task', '释放并重试', 'primary', 'refresh') + mk('view-run', '查看日志') + mk('release-task', '释放认领');
    } else if (lease.memberId === me) {
      notes = `<p class="task-note">你已认领这个工作包。租约约 ${mins} 分钟后到期；也可以释放它。</p>`;
      if (run) actions = mk('view-run', '查看日志');
      actions += mk('release-task', '释放认领');
    } else {
      notes = `<p class="task-note">${esc(lease.memberName || '队友')} 正在自己的电脑上推进这个工作包。</p>`;
    }
  } else if (pkg.state === 'submitted') {
    const sub = pkg.submission || {};
    const checks = sub.checks || [];
    const passed = checks.filter((c) => c.ok).length;
    notes = `<p class="task-note good">${icon('check', 12)} ${checks.length ? `Hub 验收 ${passed}/${checks.length} 通过 · ` : ''}等待集成</p>`;
    if (canIntegrate) actions = mk('integrate', project.localOrigin ? '集成并回传本地' : '集成到集成分支', 'primary', 'gitMerge');
  } else if (pkg.state === 'integrated') {
    if (project.localOrigin?.upToDate) notes = `<p class="task-note good">${icon('check', 12)} 已集成并回传上传者本地。</p>`;
    else if (project.localOrigin) notes = `<p class="task-note">${icon('check', 12)} 集成完成，上传者本地待同步。</p>`;
    else notes = `<p class="task-note good">${icon('check', 12)} 已集成到集成分支。</p>`;
  }

  const v5Lane = pkg.state === 'claimed' ? 'running' : pkg.state;
  const commit = pkg.submission?.commit || pkg.submission?.integrationCommit || '';
  const leftFoot = commit
    ? `<span class="task-sha">${icon('gitCommit', 11)} ${esc(shortSha(commit))}</span>`
    : `<span class="task-sha">${icon('terminal', 11)} g${pkg.generation || 0} · ${esc(harnessName)}</span>`;
  const foldKey = `${project.id}:${pkg.id}`;
  const collapsed = state.collapsedCards.has(foldKey);
  const stackIdx = Math.min(arguments[2] || 0, 8);
  return `<article class="task-card state-${pkg.state}${collapsed ? ' is-collapsed' : ''}" data-package="${esc(pkg.id)}" data-lane="${v5Lane}" style="--stack-idx:${stackIdx}" aria-label="${esc(pkg.id)} ${esc(pkg.title)}">
    <div class="task-top">
      <div class="task-top-left">
        <button class="task-fold-btn" type="button" data-action="toggle-card-fold" data-id="${esc(pkg.id)}" aria-expanded="${!collapsed}" title="${collapsed ? '展开任务卡片' : '折叠收纳任务卡片'}">▾</button>
        <span class="task-id"># ${esc(pkg.id)}</span>
        <span class="task-collapsed-title" title="${esc(pkg.title)}">${esc(pkg.title)}</span>
      </div>
      <span class="task-tags"><span class="mini-tag ${unmetDependencies.length ? 'warn' : ''}">G${pkg.generation || 0}</span>${unmetDependencies.length ? `<span class="mini-tag lock">${icon('lock', 10)} 依赖 ${esc(dependsOn.join(', '))}</span>` : ''}${canEdit ? `<button class="task-edit" type="button" data-action="edit-package" data-id="${esc(pkg.id)}" aria-label="编辑 ${esc(pkg.id)}" title="编辑工作包">${icon('more', 13)}</button>` : ''}</span>
    </div>
    <div class="task-collapse-body">
      <h3 class="task-title">${esc(pkg.title)}</h3>
      <div class="task-owner-row">${memberAvatarV5(project, ownerId)}<span class="task-owner"><b>${esc(owner?.name || '任何成员')}</b> · ${owner ? '负责人' : '可认领'}</span><span class="task-harness"><i></i>${esc(harnessName)}</span></div>
      <div class="task-scopes">${writeChips}${depChips}</div>
      <div class="task-accept">${icon('terminal', 11)}<code>${esc(acceptText)}</code></div>
      ${notes}
      <div class="task-sep"></div>
      <div class="task-foot">${leftFoot}<div class="task-actions">${actions}</div></div>
    </div>
  </article>`;
}

function renderProject() {
  const project = state.project;
  if (!project) return;
  const viewer = memberById(project, project.viewerMemberId);
  const permissions = project.permissions || {};
  const canManagePackages = permissions.managePackages ?? project.canManage;
  const canCreatePackage = permissions.createPackage ?? canManagePackages;
  const total = project.packages.length;
  const done = project.packages.filter((pkg) => pkg.state === 'integrated').length;
  const bootIndex = Math.max(0, (state.boot?.projects || []).findIndex((p) => p.id === project.id));
  const number = String(bootIndex + 1).padStart(3, '0');
  const setText = (id, text) => { const el = document.getElementById(id); if (el) el.textContent = text; };
  setText('top-crumb', '项目工作台');
  setText('top-index', '02');
  setText('ws-code', `DOSSIER · PRJ-${number}`);
  setText('ws-title', project.name);
  setText('ws-desc', project.description || '还没有项目描述。');
  setText('ws-watermark', number);
  const ownerEl = document.getElementById('ws-owner');
  if (ownerEl) ownerEl.innerHTML = `<span class="role-badge ${project.viewerRole === 'owner' ? '' : 'member'}">${roleShort(project.viewerRole)} / ${roleLabel(project.viewerRole)}</span>${memberAvatarV5(project, project.viewerMemberId)}`;
  const tags = document.getElementById('ws-tags');
  if (tags) {
    const ok = total > 0 && done === total;
    tags.innerHTML = `<span class="ws-tag">${v5('layers')}范围清单 r${project.revision}</span>
      <span class="ws-tag">${v5('users')}${project.members.length} 位成员</span>
      <span class="ws-tag">${v5('archive')}${total} 个工作包</span>
      <span class="ws-tag ${ok ? 'ok' : 'signal'}" id="ws-integration-chip">${v5(ok ? 'check' : 'bolt')}${ok ? '全部已集成' : `${done} / ${total} 已集成`}</span>
      <span class="ws-tag">${v5('link')}${esc(project.baseBranch)}</span>`;
  }
  const uplink = document.querySelector('#view-workspace .uplink');
  const local = project.localOrigin;
  if (uplink) uplink.classList.toggle('hidden', !local);
  if (local) {
    setText('uplink-path', local.path || '');
    setText('uplink-branch', local.branch || project.baseBranch || 'main');
    const status = document.getElementById('uplink-status');
    if (status) {
      let text = 'Hub 集成结果已更新，可以回传本地';
      if (!local.exists) text = '本地路径暂时不可访问';
      else if (local.clean === false) text = '本地有未提交改动，暂不能自动回传';
      else if (local.currentBranch !== local.branch) text = `当前在 ${local.currentBranch || '未知分支'}，上传时是 ${local.branch}`;
      else if (local.upToDate) text = '本地已与 Hub 集成结果一致';
      status.innerHTML = `<i class="dot-live"></i><span>${esc(text)}</span>`;
    }
    const sync = document.getElementById('btn-sync-local');
    if (sync) { sync.disabled = !local.exists || Boolean(local.upToDate); sync.innerHTML = `${v5('refresh')}${local.upToDate && local.exists ? '已是最新' : '同步本地'}`; }
    const showOriginBtn = document.getElementById('btn-show-origin');
    if (showOriginBtn) showOriginBtn.disabled = !local.exists;
  }
  setText('board-total', `${String(done).padStart(2, '0')} / ${String(total).padStart(2, '0')} INTEGRATED`);
  const deckBtn = document.getElementById('btn-deck-mode');
  if (deckBtn) {
    deckBtn.classList.toggle('is-active', state.deckMode);
    deckBtn.textContent = state.deckMode ? '叠层滑条: 开' : '叠层滑条: 关';
  }
  const allFoldBtn = document.getElementById('btn-fold-all');
  if (allFoldBtn) {
    const allFolded = total > 0 && project.packages.every((pkg) => state.collapsedCards.has(`${project.id}:${pkg.id}`));
    allFoldBtn.textContent = allFolded ? '全部展开' : '全部折叠';
  }
  const newPkgBtn = document.getElementById('btn-new-package');
  if (newPkgBtn) {
    newPkgBtn.classList.toggle('hidden', !canCreatePackage);
    const labelNode = newPkgBtn.querySelector('span');
    if (labelNode) labelNode.textContent = canManagePackages ? '新建工作包' : '申请新任务';
  }
  document.querySelector('#view-workspace .ws-actions')?.classList.remove('hidden');

  // V6 Workspace sub-view tabs (Kanban / Scope Map)
  document.querySelectorAll('#ws-subtabs [data-ws-tab]').forEach((tab) => {
    const active = tab.dataset.wsTab === state.wsTab;
    tab.classList.toggle('is-active', active);
    tab.setAttribute('aria-selected', String(active));
  });
  document.getElementById('panel-board')?.classList.toggle('hidden', state.wsTab !== 'board');
  document.getElementById('panel-scopemap')?.classList.toggle('hidden', state.wsTab !== 'scopemap');
  document.getElementById('board-controls')?.classList.toggle('hidden', state.wsTab !== 'board');
  if (state.wsTab === 'scopemap') renderScopeMap();
  renderSidebar();

  const laneDefs = [
    { id: 'idle', state: 'idle', num: '01', title: '待认领', en: 'QUEUED', emptyEn: 'QUEUE CLEAR', emptyCn: '暂无待认领的工作包' },
    { id: 'running', state: 'claimed', num: '02', title: '进行中', en: 'RUNNING', emptyEn: 'ENGINE IDLE', emptyCn: '尚无正在执行的任务' },
    { id: 'submitted', state: 'submitted', num: '03', title: '待验收', en: 'SUBMITTED', emptyEn: 'VERIFY CLEAR', emptyCn: '暂无等待验收的提交' },
    { id: 'integrated', state: 'integrated', num: '04', title: '已集成', en: 'INTEGRATED', emptyEn: 'AWAITING MERGE', emptyCn: '还没有已集成的交付' },
  ];
  const board = document.getElementById('board');
  if (board) {
    const prevScroll = {};
    board.querySelectorAll('[data-lane-scroll]').forEach((el) => { prevScroll[el.dataset.laneScroll] = el.scrollTop; });
    board.innerHTML = laneDefs.map((lane) => {
      const pkgs = project.packages.filter((pkg) => pkg.state === lane.state);
      const laneAllFolded = pkgs.length > 0 && pkgs.every((pkg) => state.collapsedCards.has(`${project.id}:${pkg.id}`));
      const cards = pkgs.map((pkg, idx) => taskCard(project, pkg, idx)).join('');
      const empty = `<div class="lane-empty"><b>${lane.emptyEn}</b><span>${lane.emptyCn}</span></div>`;
      return `<section class="lane lane-${lane.id}" data-lane="${lane.id}" aria-label="${lane.title}">
        <header class="lane-head">
          <span class="lane-num mono">${lane.num}</span>
          <div class="lane-title"><b>${lane.title}</b><small>${lane.en}</small></div>
          <div class="lane-head-right">
            ${pkgs.length > 0 ? `<button class="lane-fold-btn" type="button" data-action="toggle-lane-fold" data-lane-state="${lane.state}" title="${laneAllFolded ? '展开本列任务' : '折叠收纳本列任务'}">${laneAllFolded ? '展开' : '收纳'}</button>` : ''}
            <span class="lane-count" aria-label="${pkgs.length} 个">${String(pkgs.length).padStart(2, '0')}</span>
          </div>
        </header>
        <div class="lane-deck-wrap">
          <div class="lane-body lane-scroll ${state.deckMode ? 'is-deck-mode' : ''}" data-lane-scroll="${lane.id}">${cards || empty}</div>
          <div class="lane-slider-rail is-hidden" data-lane-rail="${lane.id}" title="上下拖动滑条浏览叠层任务">
            <div class="lane-slider-track" data-slider-track="${lane.id}">
              <div class="lane-slider-thumb" data-slider-thumb="${lane.id}"></div>
            </div>
          </div>
        </div>
        <div class="lane-scroll-foot hidden" data-lane-foot="${lane.id}">
          <span>↕ 叠层滑动</span>
          <span data-lane-pos="${lane.id}">1 / ${pkgs.length}</span>
        </div>
      </section>`;
    }).join('');
    board.querySelectorAll('[data-lane-scroll]').forEach((el) => {
      const saved = prevScroll[el.dataset.laneScroll];
      if (saved) el.scrollTop = saved;
    });
    requestAnimationFrame(bindLaneSliders);
  }

  const nextStates = new Map(project.packages.map((pkg) => [pkg.id, pkg.state]));
  const previousStates = state.statusSnapshots.get(project.id);
  if (previousStates && board) {
    for (const [id, current] of nextStates) {
      if (previousStates.get(id) !== current) board.querySelector(`.task-card[data-package="${cssEsc(id)}"]`)?.classList.add('is-new');
    }
  }
  state.statusSnapshots.set(project.id, nextStates);

  const events = (project.events || []).filter((event) => event.type !== 'lease.renewed').slice(0, 3);
  const logItems = document.getElementById('ws-log-items');
  if (logItems) {
    const logHtml = events.map((event) => {
      const tone = event.type === 'package.integrated' ? 'good' : (event.type === 'package.submitted' || event.type === 'project.uploaded' ? 'info' : (event.type.includes('claimed') ? 'signal' : 'info'));
      return `<div class="log-item" data-tone="${tone}"><span class="log-dot" aria-hidden="true"></span><div class="log-body"><p class="log-text">${describeEvent(event)}</p><span class="log-time">${esc(timeAgo(event.at))}</span></div></div>`;
    }).join('');
    logItems.style.gridTemplateColumns = `repeat(${Math.max(1, events.length)}, minmax(0, 1fr))`;
    logItems.innerHTML = events.length ? logHtml : '<div class="log-empty">这个项目还没有动态。</div>';
  }
  viewRoot.dataset.projectId = project.id;
}

function ownerPackageForPath(project, entryPath, kind) {
  const candidate = kind === 'dir' ? `${entryPath}/` : entryPath;
  const activePkgs = (project.packages || []).filter((p) => p.state !== 'integrated');
  for (const pkg of activePkgs) {
    for (const w of pkg.write || []) {
      if (w === candidate || (w.endsWith('/') && candidate.startsWith(w)) || (kind === 'dir' && w.startsWith(candidate))) {
        return pkg;
      }
    }
  }
  const integratedPkgs = (project.packages || []).filter((p) => p.state === 'integrated');
  for (const pkg of integratedPkgs) {
    for (const w of pkg.write || []) {
      if (w === candidate || (w.endsWith('/') && candidate.startsWith(w))) return pkg;
    }
  }
  return null;
}

function renderScopeMap() {
  const host = document.getElementById('scopemap-tree');
  const project = state.project;
  if (!host || !project) return;
  if (!state.tree || state.tree.projectId !== project.id) {
    host.innerHTML = '<div class="tree-truncated">正在加载仓库文件树…</div>';
    void loadTreeFor(project.id).then(() => { if (state.wsTab === 'scopemap' && state.project?.id === project.id) renderScopeMap(); });
    return;
  }
  const entries = buildTreeEntries(state.tree.files || []);
  const q = String(state.scopeMapQuery || '').trim().toLowerCase();
  const hits = q ? entries.filter((e) => e.path.toLowerCase().includes(q)) : entries;
  const shown = hits.slice(0, 300);
  const stateLabels = { idle: '待认领', claimed: '进行中', submitted: '待验收', integrated: '已集成' };
  const canCreate = project.permissions?.createPackage ?? project.permissions?.managePackages ?? project.canManage;
  if (!shown.length) {
    host.innerHTML = '<div class="tree-truncated">没有匹配的文件或目录。</div>';
    return;
  }
  host.innerHTML = shown.map((entry) => {
    const owner = ownerPackageForPath(project, entry.path, entry.kind);
    const isOccupied = owner && owner.state !== 'integrated';
    const candidate = entry.kind === 'dir' ? `${entry.path}/` : entry.path;
    const ownerMember = owner ? memberName(project, owner.owner) : '';
    const clickable = canCreate && !isOccupied;
    return `<div class="scopemap-row ${clickable ? 'is-free' : ''}" style="--depth:${entry.depth}" ${clickable ? `data-action="new-package-scope" data-scope="${esc(candidate)}" title="点击以 ${esc(candidate)} 为范围新建/申请任务"` : ''}>
      <div class="scopemap-path">
        <span class="tree-ico ${entry.kind}">${icon(entry.kind === 'dir' ? 'folder' : 'file', 13)}</span>
        <span>${esc(entry.name)}${entry.kind === 'dir' ? '/' : ''}</span>
      </div>
      ${owner
        ? `<span class="scopemap-badge ${esc(owner.state)}">#${esc(owner.id)} · ${esc(ownerMember)} · ${stateLabels[owner.state] || owner.state}</span>`
        : `<span class="scopemap-badge free">${canCreate ? '空闲 · 点击划域' : '空闲'}</span>`}
    </div>`;
  }).join('') + (hits.length > shown.length ? `<div class="tree-truncated">已显示前 ${shown.length} / ${hits.length} 项，输入关键词可快速过滤。</div>` : '');
}

function renderProjectError() {
  const error = state.projectError;
  setWsField('ws-title', '无法加载项目');
  setWsField('ws-desc', error?.message || '未知错误');
  const tags = document.getElementById('ws-tags'); if (tags) tags.innerHTML = '';
  const owner = document.getElementById('ws-owner'); if (owner) owner.innerHTML = '';
  document.querySelector('#view-workspace .uplink')?.classList.add('hidden');
  const board = document.getElementById('board');
  if (board) board.innerHTML = `<div class="workspace-empty"><b>无法加载项目</b><br>${esc(error?.message || '未知错误')}<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:9px"><button class="task-action primary" type="button" data-action="refresh">${icon('refresh', 13)} 重试</button><button class="task-action ghost" type="button" data-action="go-home">${icon('arrowLeft', 13)} 返回项目列表</button></div></div>`;
  const btn = document.getElementById('btn-new-package'); if (btn) btn.classList.add('hidden');
  document.querySelector('#view-workspace .ws-actions')?.classList.add('hidden');
  const total = document.getElementById('board-total'); if (total) total.textContent = '— / —';
}
function setWsField(id, text) { const el = document.getElementById(id); if (el) el.textContent = text; }
function renderProjectLoading() {
  setWsField('top-crumb', '项目工作台'); setWsField('top-index', '02');
  setWsField('ws-title', '正在连接项目…'); setWsField('ws-desc', '正在从 Hub 读取范围清单、工作包与最新动态。');
  setWsField('ws-code', 'DOSSIER · SYNC'); setWsField('ws-watermark', '000');
  const tags = document.getElementById('ws-tags'); if (tags) tags.innerHTML = '';
  const owner = document.getElementById('ws-owner'); if (owner) owner.innerHTML = '';
  document.querySelector('#view-workspace .uplink')?.classList.add('hidden');
  const board = document.getElementById('board');
  if (board) board.innerHTML = '<div class="workspace-empty lane-empty"><b>LOADING PROJECT…</b><span>读取工作包与活动流</span></div>';
  const total = document.getElementById('board-total'); if (total) total.textContent = '— / —';
  const btn = document.getElementById('btn-new-package'); if (btn) btn.classList.add('hidden');
  document.querySelector('#view-workspace .ws-actions')?.classList.add('hidden');
}

const VIEW_META_V5 = {
  dashboard: { target: 'dashboard', crumb: '协同总览', index: '01', title: '协同总览 · AgentLink Studio OVERLINK' },
  project: { target: 'workspace', crumb: '项目工作台', index: '02', title: '项目工作台 · AgentLink Studio OVERLINK' },
};
function renderView() {
  document.body.classList.remove('is-booting');
  const loading = document.getElementById('boot-loading');
  if (loading) loading.remove();
  if (!state.boot) {
    if (state.error) {
      document.querySelectorAll('#view-root > .view').forEach((el) => el.classList.remove('is-active'));
      let host = document.getElementById('boot-loading');
      if (!host) { host = document.createElement('div'); host.id = 'boot-loading'; viewRoot.appendChild(host); }
      host.className = 'view-error';
      host.innerHTML = `<h2>Studio 启动失败</h2><p>${esc(errorLabel(state.error))}</p><div style="display:flex;gap:8px;flex-wrap:wrap"><button class="task-action primary" type="button" data-action="retry-boot">${icon('refresh', 14)} 再试一次</button><button class="task-action ghost" type="button" data-action="open-settings">${icon('settings', 14)} 检查 Hub 连接</button></div>`;
    }
    return;
  }
  const meta = VIEW_META_V5[state.view] || VIEW_META_V5.dashboard;
  document.body.dataset.view = meta.target;
  document.title = 'AgentLink Studio';
  document.querySelectorAll('#view-root > .view').forEach((section) => section.classList.toggle('is-active', section.dataset.view === meta.target));
  const crumb = document.getElementById('top-crumb'); if (crumb) crumb.textContent = meta.crumb;
  const topIndex = document.getElementById('top-index'); if (topIndex) topIndex.textContent = meta.index;
  const topInvite = document.getElementById('btn-top-invite');
  if (topInvite) topInvite.classList.toggle('hidden', state.view !== 'project' || !state.project);
  document.querySelectorAll('#app .nav-item[data-nav]').forEach((btn) => {
    const nav = btn.dataset.nav;
    const active = (nav === 'workspace' && state.view === 'project') || (nav === 'dashboard' && state.view === 'dashboard') || nav === state.view;
    btn.classList.toggle('is-active', active);
    btn.classList.toggle('active', active);
    if (active) btn.setAttribute('aria-current', 'page'); else btn.removeAttribute('aria-current');
  });
  if (state.lastRenderedView !== undefined && state.lastRenderedView !== state.view) flashViewSwitch();
  state.lastRenderedView = state.view;
  if (state.view === 'dashboard') { renderDashboard(); if (field.canvas && !field.active) startField(); }
  else if (state.view === 'project') {
    if (state.projectError) renderProjectError();
    else if (!state.project) renderProjectLoading();
    else renderProject();
  }
}

/* -------------------------- loading project -------------------------- */

async function loadTreeFor(projectId) {
  try {
    const tree = await api('getTree', { projectId });
    state.tree = { ...tree, projectId };
    return tree;
  } catch (error) {
    toast(`读取文件树失败：${error.message}`, 'error');
    return null;
  }
}

async function loadProject(projectId, { silent = false } = {}) {
  const seq = ++state.projectSeq;
  if (!silent) { state.project = null; state.projectError = null; state.tree = null; renderView(); }
  try {
    const data = await api('getProject', { projectId });
    if (seq !== state.projectSeq) return;
    state.project = data.project;
    state.projectError = null;
    renderView();
    // Load tree in background; the scope modal needs it before opening.
    void loadTreeFor(projectId);
    // Recover per-run log snapshots for claimed packages in parallel.
    if (!silent) {
      const myClaimed = state.project.packages.filter((pkg) => pkg.state === 'claimed' && pkg.lease?.memberId === state.project.viewerMemberId);
      if (myClaimed.length) {
        let updated = false;
        await Promise.all(myClaimed.map(async (pkg) => {
          try {
            const got = await api('getRun', { projectId, packageId: pkg.id });
            if (got.run) { state.runs[got.run.key] = got.run; updated = true; }
          } catch { /* optional recovery */ }
        }));
        if (updated) renderView();
      }
    }
  } catch (error) {
    if (seq !== state.projectSeq) return;
    if (silent) { toast(`刷新项目失败：${error.message}`, 'error'); return; }
    state.projectError = error;
    state.project = null;
    renderView();
  }
}

async function openProject(projectId) {
  state.view = 'project'; state.wsTab = 'board'; state.scopeMapQuery = '';
  state.project = null; state.projectError = null; state.projectSeq += 1; state.tree = null;
  state.drawerOpen = false; state.drawerPkg = null; closeDrawer();
  mainScroll.scrollTop = 0;
  renderView();
  await loadProject(projectId);
}

async function goHome() {
  state.view = 'dashboard'; state.project = null; state.projectError = null; state.projectSeq += 1;
  closeDrawer(); state.drawerOpen = false; state.drawerPkg = null;
  mainScroll.scrollTop = 0;
  renderView();
  await refreshBootSilently();
  renderView();
}

/* -------------------------- flows -------------------------- */

async function refreshCurrent() {
  if (state.view === 'project' && state.project) { await loadProject(state.project.id, { silent: true }); await loadTreeFor(state.project.id); toast('已刷新项目状态', 'success', 1800); }
  else { await refreshBootSilently(); renderView(); }
}

async function executeStartTask(packageId, { workspaceDir = '', saveWorkspaceRoot = false } = {}) {
  const project = state.project; if (!project) return;
  const key = `start:${packageId}`; if (state.busy.has(key)) return;
  state.busy.add(key);
  try {
    const result = await api('startTask', { projectId: project.id, packageId, workspaceDir, saveWorkspaceRoot });
    state.runs[result.run.key] = result.run;
    if (result.project) state.project = result.project;
    if (saveWorkspaceRoot && workspaceDir && state.boot?.profile) {
      state.boot.profile.workspaceRoot = workspaceDir;
    }
    state.drawerOpen = true; state.drawerPkg = packageId;
    renderSidebar();
    renderView();
    renderRunDrawer();
    toast(`已认领工作包，正在 Turbo 模式自动派发给本机 ${state.boot?.agent?.label || 'Agent'}…`, 'success');
  } catch (error) {
    toast(`无法派发任务：${errorLabel(error)}`, 'error', 6500);
  } finally { state.busy.delete(key); }
}

function openDispatchModal(packageId) {
  const project = state.project; if (!project) return;
  const pkg = findPackage(packageId); if (!pkg) return;
  const defaultDir = state.boot?.profile?.workspaceRoot || '';
  const fallbackHint = state.boot?.defaultWorkspacesDir || '应用数据目录/workspaces';
  const safetyMode = state.boot?.profile?.safetyMode || 'turbo';
  const modal = setModal(`
    <div class="modal-head"><div class="modal-title"><h2>领取并自动派发任务</h2><p>${esc(pkg.title)} · 可自选非 C 盘目录或在弹窗内新建文件夹存放工作副本。</p></div>${modalCloseButton()}</div>
    <div class="modal-body">
      <div class="field"><label for="dp-dir">任务制作目录（工作副本存放位置）</label>
        <div class="folder-picker"><input class="input folder-path" id="dp-dir" value="${esc(defaultDir)}" placeholder="留空使用默认目录（${esc(fallbackHint)}）" autocomplete="off" spellcheck="false" /><button class="btn ghost" id="dp-pick" type="button">${icon('folder', 15)} 选择 / 新建文件夹</button></div>
        <div class="hint">将在所选目录下自动创建独立任务子目录，任务集成或取消后仅清理该子目录，不影响目录内其他文件。</div>
      </div>
      <label style="display:flex;align-items:center;gap:8px;font-size:12px;margin:6px 0 12px;cursor:pointer"><input type="checkbox" id="dp-remember" checked /> 记住为以后领取任务的默认制作目录</label>
      <div class="info-box">
        <strong>安全模式：</strong>${safetyMode === 'turbo' ? 'Turbo（自动批准工作区读写与命令）' : '标准写权限（workspace-write）'} · <strong>写范围：</strong>${esc((pkg.write || []).join(', ') || '未指定')}
      </div>
      <div class="form-error hidden" id="dp-error"></div>
    </div>
    <div class="modal-foot"><button class="btn ghost" type="button" data-modal-close>取消</button><button class="btn primary" id="dp-go" type="button">${icon('play', 14)} 立即领取并自动派发</button></div>
  `);
  const dirEl = modal.querySelector('#dp-dir');
  const rememberEl = modal.querySelector('#dp-remember');
  const pickEl = modal.querySelector('#dp-pick');
  const goEl = modal.querySelector('#dp-go');
  const errEl = modal.querySelector('#dp-error');
  pickEl.addEventListener('click', async () => {
    try {
      const picked = await window.studio.pickFolder({ title: '选择或新建任务制作文件夹（建议放在 D/E 盘）' });
      if (picked && !picked.canceled && picked.path) dirEl.value = picked.path;
    } catch (error) {
      errEl.textContent = errorLabel(error); errEl.classList.remove('hidden');
    }
  });
  goEl.addEventListener('click', async () => {
    const workspaceDir = dirEl.value.trim();
    const saveWorkspaceRoot = Boolean(rememberEl.checked && workspaceDir);
    goEl.disabled = true; goEl.innerHTML = `${icon('refresh', 14)} 正在认领…`;
    closeModal();
    await executeStartTask(packageId, { workspaceDir, saveWorkspaceRoot });
  });
}

async function startTaskFlow(packageId) {
  openDispatchModal(packageId);
}

async function integrateFlow(packageId) {
  const project = state.project; if (!project) return;
  const key = `integrate:${packageId}`; if (state.busy.has(key)) return;
  state.busy.add(key);
  try {
    const result = await api('integratePackage', { projectId: project.id, packageId });
    state.project = result.project;
    await loadTreeFor(project.id);
    renderView();
    if (result.sync?.ok) {
      toast(result.sync.updated ? '已集成，并已把结果回传到上传者本地目录。' : (result.sync.message || '已集成。'), 'success', 4600);
    } else if (result.sync) {
      toast(`已集成到集成分支，但回传本地失败：${result.sync.message}`, 'error', 6500);
    } else {
      toast('已集成到集成分支。', 'success');
    }
    void refreshBootSilently();
  } catch (error) {
    toast(`集成失败：${errorLabel(error)}`, 'error', 6500);
  } finally { state.busy.delete(key); }
}

async function syncOriginFlow() {
  const project = state.project; if (!project) return;
  const key = 'sync-origin'; if (state.busy.has(key)) return;
  state.busy.add(key);
  try {
    const result = await api('syncOrigin', { projectId: project.id });
    state.project = result.project;
    renderView();
    if (result.sync?.ok) toast(result.sync.message || (result.sync.updated ? '集成结果已回到本地。' : '本地已是最新。'), 'success', 4500);
    else toast(`回传本地失败：${result.sync?.message || '未知原因'}`, 'error', 6500);
  } catch (error) {
    toast(`回传本地失败：${errorLabel(error)}`, 'error', 6500);
  } finally { state.busy.delete(key); }
}

async function releaseTaskFlow(packageId) {
  const project = state.project; if (!project) return;
  const key = `release:${packageId}`; if (state.busy.has(key)) return;
  state.busy.add(key);
  try {
    const result = await api('releaseTask', { projectId: project.id, packageId });
    state.project = result.project;
    delete state.runs[`${project.id}:${packageId}`];
    if (state.drawerPkg === packageId) closeDrawer();
    renderView();
    toast('已释放认领，工作包回到待认领。', 'success');
  } catch (error) {
    toast(`释放失败：${errorLabel(error)}`, 'error', 6000);
  } finally { state.busy.delete(key); }
}

async function retryTaskFlow(packageId) {
  const project = state.project; if (!project) return;
  const key = `retry:${packageId}`; if (state.busy.has(key)) return;
  state.busy.add(key);
  try {
    const released = await api('releaseTask', { projectId: project.id, packageId });
    if (released?.project) state.project = released.project;
    delete state.runs[`${project.id}:${packageId}`];
    if (state.drawerPkg === packageId) closeDrawer();
    renderView();
    await startTaskFlow(packageId);
  } catch (error) {
    toast(`重试失败：${errorLabel(error)}`, 'error', 6500);
  } finally { state.busy.delete(key); }
}

async function cancelTaskFlow(packageId) {
  const project = state.project; if (!project) return;
  const key = `cancel:${packageId}`; if (state.busy.has(key)) return;
  state.busy.add(key);
  try {
    const result = await api('cancelTask', { projectId: project.id, packageId });
    if (result.run) state.runs[result.run.key] = result.run;
    if (result.project) state.project = result.project;
    renderView();
    if (state.drawerOpen && state.drawerPkg === packageId) renderRunDrawer();
    toast('已取消任务并释放认领。', 'success');
  } catch (error) {
    toast(`取消任务失败：${errorLabel(error)}`, 'error', 6500);
  } finally { state.busy.delete(key); }
}

function findPackage(packageId) { return state.project?.packages.find((p) => p.id === packageId) || null; }

function bindLaneSliders() {
  const board = document.getElementById('board');
  if (!board) return;
  board.querySelectorAll('[data-lane-scroll]').forEach((scroller) => {
    const id = scroller.dataset.laneScroll;
    const selId = cssEsc(id);
    const rail = board.querySelector(`[data-lane-rail="${selId}"]`);
    const track = board.querySelector(`[data-slider-track="${selId}"]`);
    const thumb = board.querySelector(`[data-slider-thumb="${selId}"]`);
    const foot = board.querySelector(`[data-lane-foot="${selId}"]`);
    const posEl = board.querySelector(`[data-lane-pos="${selId}"]`);
    if (!rail || !track || !thumb) return;
    const syncThumb = () => {
      const maxScroll = scroller.scrollHeight - scroller.clientHeight;
      const overflows = maxScroll > 8;
      rail.classList.toggle('is-hidden', !overflows);
      if (foot) foot.classList.toggle('hidden', !overflows);
      if (!overflows) return;
      const ratio = scroller.clientHeight / Math.max(1, scroller.scrollHeight);
      const thumbH = Math.max(28, Math.round(track.clientHeight * ratio));
      const progress = clamp(scroller.scrollTop / maxScroll, 0, 1);
      const top = Math.round(progress * Math.max(0, track.clientHeight - thumbH));
      thumb.style.height = `${thumbH}px`;
      thumb.style.top = `${top}px`;
      const cards = scroller.querySelectorAll('.task-card').length;
      if (posEl && cards > 0) posEl.textContent = `${Math.min(cards, Math.max(1, Math.round(progress * (cards - 1)) + 1))} / ${cards}`;
    };
    scroller.onscroll = syncThumb;
    syncThumb();
    let dragging = false; let startY = 0; let startTop = 0;
    thumb.onpointerdown = (e) => {
      e.preventDefault();
      dragging = true;
      thumb.classList.add('is-dragging');
      thumb.setPointerCapture?.(e.pointerId);
      startY = e.clientY;
      startTop = parseFloat(thumb.style.top) || 0;
    };
    thumb.onpointermove = (e) => {
      if (!dragging) return;
      const maxScroll = scroller.scrollHeight - scroller.clientHeight;
      const maxThumbTop = Math.max(1, track.clientHeight - thumb.offsetHeight);
      const nextTop = clamp(startTop + (e.clientY - startY), 0, maxThumbTop);
      scroller.scrollTop = (nextTop / maxThumbTop) * maxScroll;
    };
    const stop = () => { dragging = false; thumb.classList.remove('is-dragging'); };
    thumb.onpointerup = stop;
    thumb.onpointercancel = stop;
    track.onclick = (e) => {
      if (e.target === thumb) return;
      const rect = track.getBoundingClientRect();
      const ratio = clamp((e.clientY - rect.top) / Math.max(1, rect.height), 0, 1);
      scroller.scrollTop = ratio * (scroller.scrollHeight - scroller.clientHeight);
    };
  });
}

function closeDrawer() {
  state.drawerOpen = false; state.drawerPkg = null;
  state.motionLogState = null;
  if (state.drawerTickTimer) { clearInterval(state.drawerTickTimer); state.drawerTickTimer = null; }
  runDrawer.classList.remove('open'); runDrawer.setAttribute('aria-hidden', 'true');
  drawerLayer.classList.remove('open'); drawerLayer.setAttribute('aria-hidden', 'true');
}

function openRunDrawer(packageId) {
  state.drawerPkg = packageId; state.drawerOpen = true; state.drawerLogFilter = 'all'; renderRunDrawer();
  if (!state.drawerTickTimer) {
    state.drawerTickTimer = setInterval(() => {
      if (!state.drawerOpen || !state.drawerPkg) return;
      const run = state.runs[`${state.project?.id}:${state.drawerPkg}`];
      const el = document.getElementById('drawer-elapsed-value');
      if (run && el && !run.finishedAt) el.textContent = fmtRunElapsed(run.startedAt, null);
    }, 1000);
  }
}

function fmtRunElapsed(start, end) {
  const a = Date.parse(start || ''); const b = end ? Date.parse(end) : Date.now();
  if (!Number.isFinite(a) || !Number.isFinite(b)) return '—';
  const sec = Math.max(0, Math.floor((b - a) / 1000));
  return `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;
}

function findDrawerRun(packageId = state.drawerPkg) {
  if (!packageId || !state.project?.id) return null;
  return state.runs[`${state.project.id}:${packageId}`]
    || (state.boot?.sidebarTasks || []).find((t) => t.projectId === state.project.id && t.packageId === packageId)
    || null;
}

function renderRunDrawer() {
  if (!state.drawerOpen || !state.drawerPkg) { closeDrawer(); return; }
  const pkg = findPackage(state.drawerPkg);
  const run = findDrawerRun(state.drawerPkg);
  if (!run && !pkg) { closeDrawer(); return; }
  const project = state.project;
  const title = pkg?.title || run?.title || state.drawerPkg;
  const scopes = (pkg?.write?.length ? pkg.write : run?.write) || [];
  const desc = pkg?.description || run?.description || '';
  const guidance = pkg?.guidance || run?.guidance || '';
  const workspacePath = run?.workspace || '';
  const taskDetailCard = `
    <div class="drawer-task-spec">
      <div class="drawer-task-spec-row">
        <span class="drawer-task-spec-label">TASK BRIEF · 任务详细内容</span>
        <div>${esc(desc || '暂无任务描述。')}</div>
      </div>
      ${guidance ? `<div class="drawer-task-spec-row"><span class="drawer-task-spec-label">GUIDANCE · 补充指导</span><div>${esc(guidance)}</div></div>` : ''}
      ${scopes.length ? `<div class="drawer-task-spec-row"><span class="drawer-task-spec-label">WRITE SCOPES · 写入范围</span><div class="drawer-task-scopes">${scopes.map((s) => `<span class="drawer-task-scope">${esc(s)}</span>`).join('')}</div></div>` : ''}
      ${workspacePath ? `<div class="drawer-task-spec-row"><span class="drawer-task-spec-label">WORKSPACE FOLDER · 本机制作目录</span><div class="drawer-task-ws"><span>${esc(workspacePath)}</span></div></div>` : ''}
    </div>`;
  if (!run) {
    const canClaim = (project?.permissions?.claim ?? true) && pkg?.state === 'idle';
    runDrawer.innerHTML = `
      <div class="drawer-topline">
        <div class="drawer-kicker">TASK DOSSIER <i>/</i> ${esc(pkg.id)}</div>
        <div class="drawer-head-actions"><button class="drawer-close" type="button" data-drawer-close aria-label="关闭任务详情">${icon('x', 16)}</button></div>
      </div>
      <div class="drawer-main">
        <div>
          <h2 class="drawer-title">${esc(title)}</h2>
          <div class="drawer-meta" style="margin-top:7px">
            <span class="drawer-tag">${v5('archive')}${esc(pkg.id)}</span>
            <span class="drawer-tag">${esc({ idle: '待认领', claimed: '进行中', submitted: '待验收', integrated: '已集成' }[pkg.state] || pkg.state)}</span>
            <span class="drawer-tag">TURBO</span>
          </div>
        </div>
        ${taskDetailCard}
      </div>
      <footer class="drawer-foot">
        <span class="foot-spacer"></span>
        ${canClaim ? `<button class="btn btn-signal btn-sm" type="button" data-drawer-dispatch="${esc(pkg.id)}">${icon('play', 13)} 选目录并自动派发</button>` : ''}
        <button class="btn btn-ghost-dark btn-sm" type="button" data-drawer-close>收起</button>
      </footer>`;
    runDrawer.classList.add('open'); runDrawer.setAttribute('aria-hidden', 'false');
    drawerLayer.classList.add('open'); drawerLayer.setAttribute('aria-hidden', 'false');
    return;
  }
  const statusMap = {
    starting: { label: '准备中', cls: '', glyph: '<i class="live-dot"></i>' },
    running: { label: 'Agent 执行中', cls: '', glyph: '<i class="live-dot"></i>' },
    verifying: { label: '校验并提交中', cls: 'cyan', glyph: '<i class="live-dot"></i>' },
    success: { label: '已提交 · 待集成', cls: 'cyan', glyph: '' },
    failed: { label: '执行失败', cls: 'red', glyph: '' },
    cancelled: { label: '已取消', cls: 'red', glyph: '' },
    timed_out: { label: '已超时', cls: 'red', glyph: '' },
    released: { label: '已释放', cls: 'grey', glyph: '' },
  };
  const st = statusMap[run.status] || { label: run.status, cls: 'grey', glyph: '' };
  const active = ['starting', 'running', 'verifying'].includes(run.status);
  const cancellable = ['starting', 'running'].includes(run.status) || (run.status === 'verifying' && !run.submitting);
  const errorStatus = ['failed', 'cancelled', 'timed_out'].includes(run.status);
  const previousLogs = runDrawer.querySelector('.log-lines');
  const nearBottom = !previousLogs || previousLogs.scrollHeight - previousLogs.clientHeight - previousLogs.scrollTop < 90;
  const allLogs = run.logs || [];
  const logKey = `${run.projectId || state.project?.id || ''}:${run.packageId || state.drawerPkg}`;
  const priorLogCount = state.motionLogState?.key === logKey ? Math.min(state.motionLogState.count, allLogs.length) : 0;

  let logsHtml = '';
  const levelOf = (entry) => ({ agent: 'AGENT', tool: 'TOOL', error: 'ERR', success: 'OK', info: 'INFO' }[entry.kind] || 'INFO');
  const filteredLogs = allLogs.filter((entry) => {
    if (state.drawerLogFilter === 'tool') return entry.kind === 'tool';
    if (state.drawerLogFilter === 'error') return entry.kind === 'error';
    return true;
  });
  for (let index = 0; index < filteredLogs.length; index += 1) {
    const entry = filteredLogs[index];
    const fresh = state.drawerLogFilter === 'all' && index >= priorLogCount ? ' is-new' : '';
    const text = entry.text || entry.title || (entry.kind === 'tool' ? '工具调用' : '');
    logsHtml += `<div class="log-line${fresh}"><span class="log-time">${String(entry.seq || index + 1).padStart(3, '0')}</span><span class="log-level" data-level="${levelOf(entry)}">${levelOf(entry)}</span><span class="log-msg">${esc(text)}${entry.status ? ` <small>(${esc(entry.status)})</small>` : ''}</span></div>`;
  }
  if (!logsHtml) logsHtml = `<div class="log-empty">${allLogs.length ? '当前筛选条件下暂无日志。' : `正在等待本机 ${esc(run.harnessName || 'Agent')} 的反馈…`}</div>`;

  const phases = [['认领', 'CLAIM'], ['工作副本', 'WORKTREE'], ['执行', 'EXECUTE'], ['验收', 'VERIFY'], ['集成', 'INTEGRATE']];
  let doneCount = 0; let activeIndex = -1; let failIndex = -1;
  if (run.status === 'starting') { activeIndex = 0; }
  else if (run.status === 'running') { doneCount = 2; activeIndex = 2; }
  else if (run.status === 'verifying') { doneCount = 3; activeIndex = 3; }
  else if (run.status === 'success') { doneCount = pkg?.state === 'integrated' ? 5 : 4; activeIndex = pkg?.state === 'integrated' ? -1 : 4; }
  else if (errorStatus || run.status === 'released') {
    const fp = run.failedPhase === 'starting' ? 0 : (run.failedPhase === 'verifying' ? 3 : 2);
    doneCount = fp; activeIndex = fp; failIndex = fp;
  }
  const phaseHtml = phases.map(([cn, en], i) => {
    const cls = i < doneCount ? 'done' : (i === activeIndex ? (i === failIndex ? 'fail' : 'active') : '');
    return `<div class="phase ${cls}"><span class="phase-node">${cls === 'done' ? '' : `<span>${i + 1}</span>`}</span><b>${cn}</b><small>${en}</small></div>`;
  }).join('');

  let result = '';
  if (run.status === 'success') result = `<div class="drawer-result">${icon('check', 14)}<span>Hub 已验证并提交，下一步：集成并回传。</span></div>`;
  if (run.status === 'cancelled') result = `<div class="drawer-result warn">${icon('clock', 14)}<span>任务已取消。Hub 租约已释放，工作副本会自动清理；日志仍保留供排查。</span></div>`;
  if (run.status === 'failed' || run.status === 'timed_out') result = `<div class="drawer-result warn">${icon('alert', 14)}<span>${esc(run.error?.message || '运行失败，请查看日志。')}</span></div>`;

  const elapsed = fmtRunElapsed(run.startedAt, run.finishedAt);
  const changed = Array.isArray(run.changedFiles) ? run.changedFiles.length : (Number.isFinite(run.changedFiles) ? run.changedFiles : '—');
  const checks = run.checks || [];
  const verify = checks.length ? `${checks.filter((c) => c.ok).length} / ${checks.length}` : '—';
  const progress = run.status === 'success' ? 82 : (errorStatus || run.status === 'released' ? 35 : (run.status === 'verifying' ? 72 : (run.status === 'starting' ? 8 : 48)));
  const progressClass = run.status === 'success' ? 'is-submitted' : (errorStatus || run.status === 'released' ? 'is-cancelled' : '');
  const model = run.model?.label || run.model?.model || '';
  const canIntegrate = project?.permissions?.integrate ?? project?.canManage;
  const projectCode = state.boot?.projects?.findIndex((p) => p.id === project?.id) + 1;
  const harness = run.harnessName || harnessLabel(run.harnessId || state.boot?.harness || 'dsh');

  const cancelBtn = cancellable ? `<button class="btn btn-danger btn-sm" type="button" data-drawer-cancel title="停止本机 Agent，释放认领并清理工作副本">${icon('x', 13)} 取消并释放认领</button>` : '';
  const integrateBtn = run.status === 'success' && canIntegrate && pkg ? `<button class="btn btn-signal btn-sm" type="button" data-action="drawer-integrate" data-id="${esc(pkg.id)}" data-package="${esc(pkg.id)}">${icon('gitMerge', 13)} 集成并回传</button>` : '';
  const showBtn = run.workspace && !run.workspaceCleaned ? `<button class="btn btn-ghost-dark btn-sm" type="button" data-drawer-show>${icon('folder', 13)} 打开工作副本</button>` : '';
  const copyBtn = allLogs.length ? `<button class="btn btn-ghost-dark btn-sm" type="button" data-drawer-copy>${icon('copy', 13)} 复制日志</button>` : '';

  runDrawer.innerHTML = `
    <div class="drawer-topline">
      <div class="drawer-kicker">EXECUTION STREAM <i>/</i> RUN-${esc(run.packageId || state.drawerPkg)} <i>·</i> PRJ-${String(Math.max(1, projectCode || 1)).padStart(3, '0')}</div>
      <div class="drawer-head-actions"><button class="drawer-close" type="button" data-drawer-close aria-label="关闭运行抽屉">${icon('x', 16)}</button></div>
    </div>
    <div class="drawer-main">
      <div>
        <h2 class="drawer-title">${esc(title)}</h2>
        <div class="drawer-meta" style="margin-top:7px">
          <span class="drawer-tag status ${st.cls} run-status ${run.status === 'success' ? 'success' : (errorStatus ? 'error' : (active ? 'running' : ''))}">${st.glyph}${esc(st.label)}</span>
          <span class="drawer-tag">${v5('archive')}${esc(run.packageId)}</span>
          <span class="drawer-tag">${v5('bolt')}${esc(harness)}</span>
          ${run.generation !== undefined ? `<span class="drawer-tag">${v5('archive')}G${run.generation}</span>` : ''}
          ${model ? `<span class="drawer-tag">${esc(model)}</span>` : ''}
          ${run.permission ? `<span class="drawer-tag">${esc(run.permission)}</span>` : ''}
        </div>
      </div>
      <div class="phase-rail" aria-label="执行阶段">${phaseHtml}</div>
      ${taskDetailCard}
      <div class="drawer-telemetry">
        <div class="tele-metric"><span>ELAPSED / 用时</span><b id="drawer-elapsed-value">${elapsed}</b></div>
        <div class="tele-metric"><span>CHANGED / 改动文件</span><b>${esc(String(changed))}</b>${changed !== '—' ? '<small>files</small>' : ''}</div>
        <div class="tele-metric ${verify !== '—' ? 'good' : ''}"><span>VERIFY / 验收</span><b>${verify}</b>${verify !== '—' ? '<small>passed</small>' : ''}</div>
      </div>
      <div class="drawer-progress ${progressClass}" aria-hidden="true"><i style="width:${progress}%"></i></div>
      ${result}
      <div class="log-panel">
        <div class="log-head">
          <span class="log-head-left">${active ? '<i class="log-live-dot"></i>' : ''}LIVE OUTPUT <span>/ ${filteredLogs.length} LINES</span></span>
          <div class="log-head-right">
            <div class="log-filters" role="group" aria-label="日志筛选">
              <button class="log-filter-pill ${state.drawerLogFilter === 'all' ? 'is-active' : ''}" type="button" data-log-filter="all">全部</button>
              <button class="log-filter-pill ${state.drawerLogFilter === 'tool' ? 'is-active' : ''}" type="button" data-log-filter="tool">工具</button>
              <button class="log-filter-pill ${state.drawerLogFilter === 'error' ? 'is-active' : ''}" type="button" data-log-filter="error">错误</button>
            </div>
            ${allLogs.length ? `<button class="log-copy-btn" type="button" data-drawer-copy>${icon('copy', 12)}COPY</button>` : ''}
          </div>
        </div>
        <div class="log-lines" data-count="${allLogs.length}" tabindex="0" aria-label="运行日志">${logsHtml}</div>
      </div>
    </div>
    <footer class="drawer-foot">
      ${copyBtn}<span class="foot-spacer"></span>${showBtn}${cancelBtn}${integrateBtn}<button class="btn btn-ghost-dark btn-sm" type="button" data-drawer-close>收起</button>
    </footer>`;
  runDrawer.classList.add('open'); runDrawer.setAttribute('aria-hidden', 'false');
  drawerLayer.classList.add('open'); drawerLayer.setAttribute('aria-hidden', 'false');
  state.motionLogState = { key: logKey, count: allLogs.length };
  const logsEl = runDrawer.querySelector('.log-lines');
  if (logsEl && nearBottom) logsEl.scrollTop = logsEl.scrollHeight;
}

drawerLayer.addEventListener('click', async (event) => {
  if (event.target.closest('[data-drawer-close]')) { closeDrawer(); return; }
  if (event.target.classList?.contains('drawer-scrim')) { closeDrawer(); return; }
  const dispatchBtn = event.target.closest('[data-drawer-dispatch]');
  if (dispatchBtn) {
    const pkgId = dispatchBtn.dataset.drawerDispatch;
    closeDrawer();
    if (pkgId) openDispatchModal(pkgId);
    return;
  }
  const logFilterBtn = event.target.closest('[data-log-filter]');
  if (logFilterBtn) { state.drawerLogFilter = logFilterBtn.dataset.logFilter || 'all'; renderRunDrawer(); return; }
  const integrate = event.target.closest('[data-action="drawer-integrate"]');
  if (integrate) { await integrateFlow(integrate.dataset.id || integrate.dataset.package); return; }
  if (event.target.closest('[data-drawer-cancel]')) {
    const packageId = state.drawerPkg;
    if (!packageId) return;
    const button = event.target.closest('[data-drawer-cancel]');
    if (button) button.disabled = true;
    await cancelTaskFlow(packageId);
    return;
  }
  if (event.target.closest('[data-drawer-show]')) {
    const run = findDrawerRun();
    if (run?.workspace && !run.workspaceCleaned) {
      const res = await window.studio.showItemInFolder(run.workspace);
      if (res && res.ok === false) toast(`无法打开目录：${run.workspace}`, 'error');
    }
    return;
  }
  if (event.target.closest('[data-drawer-copy]')) {
    const run = findDrawerRun();
    if (!run) return;
    const text = (run.logs || []).map((entry) => {
      const label = entry.kind === 'tool' ? `工具${entry.status ? ` ${entry.status}` : ''}` : ({ agent: 'Agent', error: '错误', success: '成功', info: '信息' }[entry.kind] || entry.kind);
      return `[${label}] ${entry.text || entry.title || ''}`;
    }).join('\n');
    const ok = await window.studio.copyText(text);
    toast(ok === false ? '复制失败，请检查剪贴板权限。' : '已复制运行日志。', ok === false ? 'error' : 'success');
  }
});

/* -------------------------- studio events -------------------------- */



function handleStudioEvent(event) {
  if (!event) return;
  if (event.type === 'run') {
    const run = event.run; if (!run) return;
    const previous = state.runs[run.key];
    state.runs[run.key] = run;
    if (state.drawerOpen && state.drawerPkg === run.packageId && state.project?.id === run.projectId) renderRunDrawer();
    if (state.view === 'project' && state.project?.id === run.projectId) {
      if (!previous || previous.status !== run.status) {
        const scrollTop = mainScroll.scrollTop;
        renderSidebar();
        renderView();
        mainScroll.scrollTop = scrollTop;
      }
    } else if (!previous || previous.status !== run.status) {
      renderSidebar();
    }
  } else if (event.type === 'project-updated') {
    if (state.view === 'project' && state.project?.id === event.projectId) {
      const scrollTop = mainScroll.scrollTop;
      void loadProject(event.projectId, { silent: true }).then(() => { mainScroll.scrollTop = scrollTop; });
    }
  }
}

/* -------------------------- modals -------------------------- */

function setModal(innerHtml, { wide = false } = {}) {
  if (typeof state.modalCleanup === 'function') { try { state.modalCleanup(); } catch { /* ignore */ } }
  state.modalCleanup = null;
  modalRoot.innerHTML = `<div class="modal-shell modal ${wide ? 'wide modal-wide' : ''}" role="dialog" aria-modal="true">${innerHtml}</div>`;
  modalRoot.classList.add('is-open');
  modalRoot.setAttribute('aria-hidden', 'false');
  modalRoot.onmousedown = (event) => { if (event.target === modalRoot) closeModal(); };
  modalRoot.querySelectorAll('[data-modal-close]').forEach((button) => button.addEventListener('click', closeModal));
  return modalRoot.querySelector('.modal');
}

function closeModal() {
  if (typeof state.modalCleanup === 'function') { try { state.modalCleanup(); } catch { /* ignore */ } }
  state.modalCleanup = null;
  modalRoot.innerHTML = '';
  modalRoot.classList.remove('is-open');
  modalRoot.setAttribute('aria-hidden', 'true');
}

function modalCloseButton() { return `<button class="modal-close" type="button" data-modal-close title="关闭">${icon('x', 16)}</button>`; }

async function openProjectModal() {
  let folder = null; let preview = null; let busy = false;
  const modal = setModal(`
    <div class="modal-head"><div class="modal-title"><h2>上传项目，开始协同</h2><p>把当前 Git 仓库的提交上传到 Hub。稍后你会在项目里划分修改区域，并把任务派发给本机 Agent。</p></div>${modalCloseButton()}</div>
    <div class="modal-body">
      <div class="field"><label for="pf-name">项目名称</label><input class="input" id="pf-name" placeholder="例如：TaskFlow 结算模块" autocomplete="off" /></div>
      <div class="field"><label for="pf-desc">项目描述（可选）</label><textarea class="textarea" id="pf-desc" rows="2" placeholder="这个项目要一起做什么？"></textarea></div>
      <div class="field"><label for="pf-folder">项目文件夹</label>
        <div class="folder-picker"><input class="input folder-path" id="pf-folder" placeholder="点击右侧选择，或直接粘贴本地 Git 项目路径" autocomplete="off" spellcheck="false" /><button class="btn ghost" id="pf-pick" type="button">${icon('folder', 15)} 选择文件夹</button></div>
        <div class="hint">需要是一个干净的 Git 仓库（已提交、无未提交改动）。上传的是已经提交的 Git 历史；不会上传未提交内容。</div>
      </div>
      <div id="pf-preview"></div>
      <div class="form-error hidden" id="pf-error"></div>
    </div>
    <div class="modal-foot"><button class="btn ghost" type="button" data-modal-close>取消</button><button class="btn primary" id="pf-upload" type="button" disabled>${icon('send', 15)} 上传到 Hub 并继续</button></div>
  `);
  const nameEl = modal.querySelector('#pf-name'); const descEl = modal.querySelector('#pf-desc');
  const folderEl = modal.querySelector('#pf-folder'); const previewEl = modal.querySelector('#pf-preview');
  const errorEl = modal.querySelector('#pf-error'); const uploadEl = modal.querySelector('#pf-upload');
  const pickEl = modal.querySelector('#pf-pick');
  function setError(text) { errorEl.textContent = text || ''; errorEl.classList.toggle('hidden', !text); }
  function refreshUpload() { uploadEl.disabled = busy || !preview || !preview.isGit || !preview.clean || !preview.head || !preview.branch; }
  function setBusy(value, label) { busy = value; pickEl.disabled = value; refreshUpload(); if (label) uploadEl.innerHTML = `${icon('refresh', 15)} ${esc(label)}`; else uploadEl.innerHTML = `${icon('send', 15)} 上传到 Hub 并继续`; }
  function renderPreview() {
    if (!preview) { previewEl.innerHTML = ''; refreshUpload(); return; }
    if (!preview.isGit) {
      previewEl.innerHTML = `<div class="preview-card warn"><div class="preview-title">这个文件夹还不是 Git 仓库</div><div>Studio 可以帮你初始化：执行 git init、把当前文件全部加入并创建首次提交，然后就可以上传到 Hub。</div><div class="preview-actions"><button class="btn soft small" id="pf-init" type="button">${icon('gitBranch', 13)} 初始化 Git 并创建首次提交</button></div></div>`;
      const b = previewEl.querySelector('#pf-init'); if (b) b.addEventListener('click', initRepo);
      refreshUpload(); return;
    }
    if (preview.dirtyFiles > 0) {
      previewEl.innerHTML = `<div class="preview-card warn"><div class="preview-title">有 ${preview.dirtyFiles} 个未提交的本地改动</div><div>为避免把不完整状态传到 Hub，请先提交或暂存这些改动。${preview.dirtyPreview?.length ? `<div class="mono" style="font-size:11px;margin-top:5px;white-space:pre-wrap">${esc(preview.dirtyPreview.slice(0, 4).join('\n'))}</div>` : ''}</div><div class="preview-actions"><button class="btn soft small" id="pf-commit" type="button">${icon('check', 13)} 提交全部本地改动后继续</button></div></div>`;
      const b = previewEl.querySelector('#pf-commit'); if (b) b.addEventListener('click', commitLocal);
      refreshUpload(); return;
    }
    if (!preview.head) {
      previewEl.innerHTML = `<div class="preview-card warn"><div class="preview-title">Git 仓库还没有提交</div><div>当前分支 ${esc(preview.branch || 'main')} 还没有 commit。创建首次提交后即可上传。</div><div class="preview-actions"><button class="btn soft small" id="pf-commit" type="button">${icon('check', 13)} 创建首次提交</button></div></div>`;
      const b = previewEl.querySelector('#pf-commit'); if (b) b.addEventListener('click', commitLocal);
      refreshUpload(); return;
    }
    if (!preview.branch) {
      previewEl.innerHTML = `<div class="preview-card warn"><div class="preview-title">当前是 detached HEAD</div><div>请先在本地切到一个分支（例如 main）再上传。</div></div>`; refreshUpload(); return;
    }
    previewEl.innerHTML = `<div class="preview-card ok"><div class="preview-title">可以上传</div><div>Git 仓库干净 · 分支 <code>${esc(preview.branch)}</code> · ${preview.fileCount} 个文件 · 最近提交：${esc(shorten(preview.subject || preview.head, 60))}</div><div class="hint">将创建 Hub 项目并推送初始分支。上传后可以在软件内划分修改区域。</div></div>`;
    refreshUpload();
  }
  async function refreshPreview() {
    if (!folder) return;
    preview = await api('previewFolder', { folder });
    renderPreview();
  }
  async function initRepo() {
    if (busy) return; setError(''); setBusy(true); previewEl.innerHTML = `<div class="preview-card"><div>${icon('refresh', 14)} 正在初始化 Git 并提交…</div></div>`;
    try { preview = await api('initLocalRepo', { folder }); busy = false; setBusy(false); renderPreview(); toast('已初始化 Git 并创建首次提交。', 'success'); }
    catch (error) { busy = false; setBusy(false); renderPreview(); setError(`${errorLabel(error)}`); }
  }
  async function commitLocal() {
    if (busy) return; setError(''); setBusy(true);
    try { preview = await api('commitLocalChanges', { folder, message: 'Save local changes before uploading to AgentLink Hub' }); setBusy(false); renderPreview(); toast('本地改动已提交，可以上传了。', 'success'); }
    catch (error) { setBusy(false); setError(`${errorLabel(error)}`); }
  }
  async function selectFolderPath(nextPath) {
    const clean = String(nextPath || '').trim();
    if (!clean) return;
    folder = clean;
    folderEl.value = folder; folderEl.classList.add('set'); setError('');
    if (!nameEl.value.trim()) nameEl.value = basenameOfPath(folder);
    preview = null; previewEl.innerHTML = `<div class="preview-card"><div>${icon('refresh', 14)} 正在检查本地 Git 状态…</div></div>`;
    try { await refreshPreview(); }
    catch (error) { preview = null; previewEl.innerHTML = ''; refreshUpload(); setError(`读取文件夹失败：${errorLabel(error)}`); }
  }
  folderEl.addEventListener('change', () => { if (!busy && folderEl.value.trim() && folderEl.value.trim() !== folder) void selectFolderPath(folderEl.value); });
  folderEl.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !busy && folderEl.value.trim()) { e.preventDefault(); void selectFolderPath(folderEl.value); } });
  pickEl.addEventListener('click', async () => {
    if (busy) return;
    try {
      const picked = await window.studio.pickFolder();
      if (!picked || picked.canceled || !picked.path) return;
      await selectFolderPath(picked.path);
    } catch (error) { setError(`读取文件夹失败：${errorLabel(error)}`); }
  });
  uploadEl.addEventListener('click', async () => {
    if (busy || uploadEl.disabled) return;
    setError('');
    const name = nameEl.value.trim(); if (!name) { setError('请填写项目名称。'); return; }
    setBusy(true, '正在上传…');
    try {
      const result = await api('createProject', { folder, name, description: descEl.value.trim() });
      setBusy(false); closeModal();
      toast('项目已上传到 Hub。现在可以划分修改区域了。', 'success', 4500);
      state.boot = await api('bootstrap');
      renderSidebar();
      await openProject(result.project.id);
    } catch (error) { setBusy(false); setError(`${errorLabel(error)}`); }
  });
  nameEl.focus();
}

function openJoinModal() {
  const defaultUrl = state.boot?.profile?.hubUrl || 'http://127.0.0.1:8787';
  const modal = setModal(`<div class="modal-head"><div class="modal-title"><h2>用邀请码加入项目</h2><p>输入项目负责人发给你的 Hub 地址和一次性邀请码。加入后你会看到项目看板，并在自己的电脑上使用本机 Agent。</p></div>${modalCloseButton()}</div>
    <div class="modal-body">
      <div class="field"><label for="join-url">Hub 地址</label><input class="input" id="join-url" value="${esc(defaultUrl)}" spellcheck="false" /></div>
      <div class="field"><label for="join-code">邀请码</label><input class="input" id="join-code" placeholder="ainv_…" spellcheck="false" autocomplete="off" /><div class="hint">邀请码由负责人在项目的“邀请成员”里生成。加入后这个 Hub 会成为当前工作区的联络点。</div></div>
      <div class="form-error hidden" id="join-error"></div>
    </div>
    <div class="modal-foot"><button class="btn ghost" type="button" data-modal-close>取消</button><button class="btn primary" id="join-submit" type="button">${icon('users', 15)} 加入项目</button></div>`);
  const codeEl = modal.querySelector('#join-code'); const urlEl = modal.querySelector('#join-url'); const errorEl = modal.querySelector('#join-error'); const submitEl = modal.querySelector('#join-submit');
  function setError(text) { errorEl.textContent = text || ''; errorEl.classList.toggle('hidden', !text); }
  codeEl.focus();
  submitEl.addEventListener('click', async () => {
    const code = codeEl.value.trim(); const hubUrl = urlEl.value.trim();
    if (!code) { setError('请输入邀请码。'); return; }
    submitEl.disabled = true; submitEl.innerHTML = `${icon('refresh', 15)} 正在加入…`;
    try {
      const result = await api('joinProject', { hubUrl, code });
      closeModal(); toast('已加入项目。', 'success');
      state.boot = await api('bootstrap'); renderSidebar();
      await openProject(result.project.id);
    } catch (error) { submitEl.disabled = false; submitEl.innerHTML = `${icon('users', 15)} 加入项目`; setError(errorLabel(error)); }
  });
}

function openSettingsModal() {
  const boot = state.boot; if (!boot) return;
  const harnesses = boot.harnesses || [];
  const currentHarness = boot.harness || boot.profile?.harness || 'dsh';
  const currentInfo = harnesses.find((h) => h.id === currentHarness) || boot.agent || { name: currentHarness, loginHint: '' };
  const harnessOptions = harnesses.map((h) => `<option value="${esc(h.id)}" ${h.id === currentHarness ? 'selected' : ''}>${esc(h.name)}${h.kind === 'acp' ? ' (ACP)' : ' (JSONL)'}${h.available ? ' · 已检测到' : ' · 未检测到'}</option>`).join('');
  const modal = setModal(`<div class="modal-head"><div class="modal-title"><h2>Studio 设置</h2><p>你的本机身份与 Hub 联络点。修改名字会同步到你参与的项目成员显示。</p></div>${modalCloseButton()}</div>
    <div class="modal-body">
      <div class="settings-group">
        <div class="settings-group-head"><b>01</b><span>本机身份与执行 ENGINE</span></div>
        <div class="field"><label for="set-name">我的名字</label><input class="input" id="set-name" value="${esc(boot.profile.name)}" maxlength="60" /><div class="hint">队友在范围清单、成员列表和提交里看到的名字。</div></div>
        <div class="field"><label for="set-harness">本机执行 Harness</label><select class="select" id="set-harness">${harnessOptions}</select>
          <div class="hint">这台电脑派发工作时使用的本机工具。两台电脑推荐选择同一个，但 Hub 不强制一致；每次提交都会记录实际使用的 Harness。</div>
          <div class="info-box" id="set-harness-note" style="margin-top:6px">${esc(currentInfo.name || '')}：${esc(currentInfo.loginHint || '')}</div>
        </div>
        <div class="form-row">
          <div class="field"><label for="set-timeout">单次运行超时（分钟）</label><input class="input" id="set-timeout" type="number" min="0" max="10080" step="1" value="${Math.max(0, Math.round((boot.profile.runTimeoutSeconds ?? 1800) / 60))}" /><div class="hint">超时自动停止并释放认领；0 表示不限。</div></div>
          <div class="field"><label for="set-concurrency">本机并发上限</label><input class="input" id="set-concurrency" type="number" min="1" max="5" step="1" value="${Math.min(5, Math.max(1, Number(boot.profile.maxConcurrentRuns) || 1))}" /><div class="hint">同时运行任务数（1~5，默认 1）。</div></div>
        </div>
        <div class="field"><label for="set-workspace-root">默认任务制作目录（工作副本路径，可避开 C 盘）</label>
          <div class="folder-picker"><input class="input folder-path" id="set-workspace-root" value="${esc(boot.profile.workspaceRoot || '')}" placeholder="留空使用默认目录（${esc(boot.defaultWorkspacesDir || '')}）" autocomplete="off" spellcheck="false" /><button class="btn ghost small" id="set-workspace-pick" type="button">${icon('folder', 14)} 选择 / 新建</button></div>
          <div class="hint">领取任务时会在此目录下创建独立任务子目录，避免占用 C 盘系统空间。</div>
        </div>
        <div class="field"><label for="set-safety">自动派发安全模式</label>
          <select class="select" id="set-safety">
            <option value="turbo" ${(boot.profile.safetyMode || 'turbo') === 'turbo' ? 'selected' : ''}>Turbo（推荐：自动批准工作区读写与命令，减少中断）</option>
            <option value="workspace-write" ${boot.profile.safetyMode === 'workspace-write' ? 'selected' : ''}>标准写权限（workspace-write）</option>
          </select>
        </div>
      </div>

      <div class="settings-group">
        <div class="settings-group-head"><b>02</b><span>HUB 联络点与账号安全</span></div>
        <div class="field"><label for="set-hub">Hub 联络点地址</label><input class="input" id="set-hub" value="${esc(boot.profile.hubUrl)}" spellcheck="false" /><div class="hint">本机开发默认 http://127.0.0.1:8787。跨地区协作请填所有成员可访问的地址（建议 HTTPS）。</div></div>
        <div class="field"><label>Hub 账号安全</label>
          <div class="hint" id="set-account-state">${boot.account?.hasPassword ? '当前 Hub 账号已设置密码。' : '当前 Hub 账号尚未设置密码（目前只有本机 token）；可设置密码以便登录与恢复。'}</div>
          ${boot.account && !boot.account.hasPassword ? `<div style="display:flex;gap:8px;align-items:center;margin-top:8px"><input class="input" id="set-account-password" type="password" autocomplete="new-password" placeholder="设置密码（至少 8 个字符）" /><button class="btn ghost small" id="set-account-password-btn" type="button">设置密码</button></div>` : ''}
          <div class="hint" id="set-account-recovery"></div>
        </div>
        <details style="margin-bottom:10px"><summary style="cursor:pointer;font-size:12px;font-weight:600;color:#2c4438">登录已有账号 / 账号恢复</summary>
          <div class="field" style="margin-top:10px"><label for="set-login-name">已有 Hub 账号名</label><input class="input" id="set-login-name" maxlength="60" autocomplete="username" /></div>
          <div class="form-row">
            <div class="field"><label for="set-login-password">账号密码</label><input class="input" id="set-login-password" type="password" autocomplete="current-password" /></div>
            <div class="field"><label>&nbsp;</label><button class="btn primary" id="set-account-login" type="button">登录已有账号</button></div>
          </div>
          <div class="hint">登录会替换本机当前 Hub 会话；本机原有项目记录不会删除。修改 Hub 地址请先保存设置。</div>
          <div class="field" style="margin-top:8px"><label for="set-recovery-code">恢复码（设置密码时仅显示一次）</label><input class="input" id="set-recovery-code" spellcheck="false" autocomplete="off" placeholder="alrc_..." /></div>
          <div class="form-row">
            <div class="field"><label for="set-recovery-password">新密码（至少 8 个字符）</label><input class="input" id="set-recovery-password" type="password" autocomplete="new-password" /></div>
            <div class="field"><label>&nbsp;</label><button class="btn ghost" id="set-account-recover" type="button">用恢复码重置密码</button></div>
          </div>
        </details>
      </div>

      <div class="settings-group">
        <div class="settings-group-head"><b>03</b><span>应用更新 · TAURI UPDATER</span></div>
        <div class="field">
          <div class="hint" id="set-update-version">正在读取版本…</div>
          <div style="display:flex;gap:8px;align-items:center;margin-top:8px;flex-wrap:wrap">
            <button class="btn ghost small" id="set-update-check" type="button">${icon('refresh', 13)} 检查更新</button>
            <button class="btn primary small hidden" id="set-update-install" type="button">安装更新并重启</button>
            <span class="hint" id="set-update-status"></span>
          </div>
          <div class="hint" style="margin-top:6px">应用内更新由 Tauri 官方 updater 提供；更新包需通过 minisign 签名校验。</div>
        </div>
      </div>

      <div class="info-box">当前 Hub 状态：${boot.hub.connected ? '已连接' : '未连接'} · 保存后新的 Harness 才会生效。</div>
      <div class="form-error hidden" id="set-error"></div>
    </div>
    <div class="modal-foot"><button class="btn ghost" type="button" data-modal-close>取消</button><button class="btn primary" id="set-save" type="button">${icon('check', 15)} 保存设置</button></div>`);
  const errorEl = modal.querySelector('#set-error'); const saveEl = modal.querySelector('#set-save');
  const harnessEl = modal.querySelector('#set-harness'); const harnessNoteEl = modal.querySelector('#set-harness-note');
  function setError(text) { errorEl.textContent = text || ''; errorEl.classList.toggle('hidden', !text); }
  const accountRecoveryEl = modal.querySelector('#set-account-recovery');
  function accountBootDone(result, message) {
    state.boot = result; closeModal(); state.view = 'dashboard'; state.project = null; state.projectSeq += 1; closeDrawer();
    renderSidebar(); renderView(); toast(message, 'success', 12000);
  }
  const setAccountPasswordBtn = modal.querySelector('#set-account-password-btn');
  if (setAccountPasswordBtn) setAccountPasswordBtn.addEventListener('click', async () => {
    const input = modal.querySelector('#set-account-password');
    const newPassword = input.value;
    if (newPassword.length < 8) { setError('密码至少需要 8 个字符。'); return; }
    setAccountPasswordBtn.disabled = true;
    try {
      const result = await api('setHubPassword', { newPassword });
      state.boot.account = { ...(state.boot.account || {}), ...(result.account || {}), hasPassword: true };
      modal.querySelector('#set-account-state').textContent = '当前 Hub 账号已设置密码。';
      accountRecoveryEl.textContent = `密码已设置。恢复码（只显示这一次，请立即保存）：${result.recoveryCode}`;
      input.value = '';
      input.disabled = true;
    } catch (error) { setAccountPasswordBtn.disabled = false; setError(errorLabel(error)); }
  });
  const loginAccountBtn = modal.querySelector('#set-account-login');
  loginAccountBtn.addEventListener('click', async () => {
    const name = modal.querySelector('#set-login-name').value.trim();
    const password = modal.querySelector('#set-login-password').value;
    if (!name || !password) { setError('请输入已有账号名和密码。'); return; }
    loginAccountBtn.disabled = true;
    try {
      const result = await api('loginAccount', { name, password });
      accountBootDone(result, `已登录 Hub 账号 ${result.account?.name || name}。`);
    } catch (error) { loginAccountBtn.disabled = false; setError(errorLabel(error)); }
  });
  const recoverAccountBtn = modal.querySelector('#set-account-recover');
  recoverAccountBtn.addEventListener('click', async () => {
    const name = modal.querySelector('#set-login-name').value.trim();
    const recoveryCode = modal.querySelector('#set-recovery-code').value.trim();
    const newPassword = modal.querySelector('#set-recovery-password').value;
    if (!name || !recoveryCode) { setError('请输入账号名和恢复码。'); return; }
    if (newPassword.length < 8) { setError('新密码至少需要 8 个字符。'); return; }
    recoverAccountBtn.disabled = true;
    try {
      const result = await api('recoverAccount', { name, recoveryCode, newPassword });
      accountBootDone(result, `密码已重置。新的恢复码（只显示这一次）：${result.recoveryCode}`);
    } catch (error) { recoverAccountBtn.disabled = false; setError(errorLabel(error)); }
  });
  const invokeTauri = window.__TAURI__?.core?.invoke;
  const updateVersionEl = modal.querySelector('#set-update-version');
  const updateCheckEl = modal.querySelector('#set-update-check');
  const updateInstallEl = modal.querySelector('#set-update-install');
  const updateStatusEl = modal.querySelector('#set-update-status');
  let availableUpdate = null;
  function setUpdateStatus(text) { updateStatusEl.textContent = text || ''; }
  if (typeof invokeTauri !== 'function') {
    updateVersionEl.textContent = '当前是 Edge 开发模式；应用内更新只支持 Tauri 安装版。';
    updateCheckEl.disabled = true;
  } else {
    invokeTauri('app_version').then((version) => { updateVersionEl.textContent = `当前版本：${version}`; }).catch(() => { updateVersionEl.textContent = '当前版本：读取失败'; });
    updateCheckEl.addEventListener('click', async () => {
      updateCheckEl.disabled = true; updateInstallEl.classList.add('hidden'); setUpdateStatus('正在检查更新…');
      try {
        availableUpdate = await invokeTauri('check_update');
        if (!availableUpdate) { setUpdateStatus('当前已是最新版本。'); return; }
        setUpdateStatus(`发现新版本 ${availableUpdate.version}。${availableUpdate.notes ? String(availableUpdate.notes).slice(0, 160) : ''}`);
        updateInstallEl.classList.remove('hidden');
      } catch (error) {
        setUpdateStatus(`检查更新失败：${error?.message || error}`);
      } finally { updateCheckEl.disabled = false; }
    });
    updateInstallEl.addEventListener('click', async () => {
      if (!availableUpdate) return;
      updateInstallEl.disabled = true; updateCheckEl.disabled = true;
      setUpdateStatus(`正在下载并安装 ${availableUpdate.version}，完成后应用会自动退出并重启…`);
      try { await invokeTauri('install_update'); }
      catch (error) { updateInstallEl.disabled = false; updateCheckEl.disabled = false; setUpdateStatus(`安装更新失败：${error?.message || error}`); }
    });
  }
  harnessEl.addEventListener('change', () => {
    const info = harnesses.find((h) => h.id === harnessEl.value);
    if (!info) { harnessNoteEl.textContent = ''; return; }
    harnessNoteEl.textContent = `${info.name}：${info.available ? `${info.message}。` : ''}${info.loginHint || ''}`;
  });
  const wsPickBtn = modal.querySelector('#set-workspace-pick');
  const wsInputEl = modal.querySelector('#set-workspace-root');
  if (wsPickBtn && wsInputEl) {
    wsPickBtn.addEventListener('click', async () => {
      try {
        const picked = await window.studio.pickFolder({ title: '选择或新建默认任务制作文件夹（建议非 C 盘）' });
        if (picked && !picked.canceled && picked.path) wsInputEl.value = picked.path;
      } catch (error) { setError(errorLabel(error)); }
    });
  }
  saveEl.addEventListener('click', async () => {
    const name = modal.querySelector('#set-name').value.trim(); const hubUrl = modal.querySelector('#set-hub').value.trim(); const harness = harnessEl.value;
    const workspaceRoot = wsInputEl ? wsInputEl.value.trim() : '';
    const safetyMode = modal.querySelector('#set-safety')?.value || 'turbo';
    if (!name) { setError('名字不能为空。'); return; }
    const timeoutMinutes = Number(modal.querySelector('#set-timeout').value);
    if (!Number.isFinite(timeoutMinutes) || timeoutMinutes < 0 || timeoutMinutes > 10080) { setError('超时时间必须在 0 到 10080 分钟之间。'); return; }
    const runTimeoutSeconds = Math.round(timeoutMinutes * 60);
    const maxConcurrentRuns = Number(modal.querySelector('#set-concurrency').value);
    if (!Number.isInteger(maxConcurrentRuns) || maxConcurrentRuns < 1 || maxConcurrentRuns > 5) { setError('本机并发任务上限必须是 1 到 5 的整数。'); return; }
    saveEl.disabled = true; saveEl.innerHTML = `${icon('refresh', 15)} 保存中…`;
    try {
      const oldHubUrl = state.boot?.profile?.hubUrl;
      const activeProjectId = state.view === 'project' ? state.project?.id : null;
      const result = await api('updateProfile', { name, hubUrl, harness, runTimeoutSeconds, maxConcurrentRuns, workspaceRoot, safetyMode });
      const hubChanged = oldHubUrl !== result.profile?.hubUrl;
      state.boot = result; closeModal();
      if (hubChanged || !activeProjectId) {
        state.view = 'dashboard'; state.project = null; state.projectSeq += 1; closeDrawer();
        renderSidebar(); renderView();
      } else {
        renderSidebar();
        await loadProject(activeProjectId, { silent: true });
        renderView();
      }
      toast(`设置已保存，当前 Harness：${result.agent?.label || harness}。`, 'success');
    } catch (error) { saveEl.disabled = false; saveEl.innerHTML = `${icon('check', 15)} 保存设置`; setError(errorLabel(error)); }
  });
}

function inviteText(hubUrl, code) {
  return `AgentLink Studio 邀请\nHub: ${hubUrl}\n邀请码: ${code}\n\n打开 AgentLink Studio → 加入项目，填入上面的 Hub 地址和邀请码。`;
}

function openInviteModal({ newInvite = null } = {}) {
  const project = state.project;
  if (!project) { toast('请先打开一个项目，再邀请成员协作。', 'info'); return; }
  const hubUrl = project.hubUrl || state.boot?.profile?.hubUrl || '';
  const permissions = project.permissions || {};
  const canManageMembers = permissions.manageMembers ?? project.canManage;
  const isOwner = project.viewerRole === 'owner';
  const membersHtml = project.members.map((m) => {
    const pending = !m.joined;
    const expired = pending && Boolean(m.inviteExpired);
    const revoked = pending && Boolean(m.inviteRevokedAt) && !m.inviteCode;
    const canManageThis = canManageInvitation(project, m);
    let right = '';
    if (pending && m.inviteCode && !expired) {
      const expiry = m.inviteExpiresAt ? `有效期至 ${new Date(m.inviteExpiresAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}` : '';
      right = `<div class="invite-box"><span class="invite-code">${esc(m.inviteCode)}</span><button class="btn ghost small" type="button" data-copy-invite data-code="${esc(m.inviteCode)}" data-name="${esc(m.name)}">${icon('copy', 12)} 复制邀请</button>${canManageThis ? `<button class="btn ghost small" type="button" data-revoke-invite data-member-id="${esc(m.id)}">撤销</button><button class="btn ghost small" type="button" data-remove-member data-member-id="${esc(m.id)}" data-member-name="${esc(m.name)}">移除</button>` : ''}</div>${expiry ? `<div class="hint">${esc(expiry)}</div>` : ''}`;
    } else if (pending) {
      right = `<span class="pill amber">${expired ? '已过期' : (revoked ? '已撤销' : '待加入')}</span>${canManageThis ? `<button class="btn ghost small" type="button" data-renew-invite data-member-id="${esc(m.id)}">重新生成邀请</button><button class="btn ghost small" type="button" data-remove-member data-member-id="${esc(m.id)}" data-member-name="${esc(m.name)}">移除</button>` : ''}`;
    }
    else {
      right = `<span class="pill green">${esc(roleLabel(m.role))}</span>`;
      const roleOptions = manageableRolesFor(project, m);
      if (roleOptions.length) {
        right += `<select class="select" data-role-select data-member-id="${esc(m.id)}" title="修改 ${esc(m.name)} 的角色" style="width:auto;padding:4px 8px;font-size:11px">${roleOptions.map((role) => `<option value="${role}" ${m.role === role ? 'selected' : ''}>${esc(roleLabel(role))}</option>`).join('')}</select>`;
      }
      if (canRemoveProjectMember(project, m)) right += `<button class="btn ghost small" type="button" data-remove-member data-member-id="${esc(m.id)}" data-member-name="${esc(m.name)}">移除</button>`;
      if (isOwner && m.joined && !m.isYou) right += `<button class="btn ghost small" type="button" data-transfer-owner data-member-id="${esc(m.id)}" data-member-name="${esc(m.name)}">转让负责人</button>`;
    }
    const subtext = pending ? (expired ? '邀请已过期，可重新生成' : (revoked ? '邀请已撤销，可重新生成' : '已邀请，尚未接受')) : roleHelp(m.role);
    return `<div class="member-row">${avatarHtml(m.name, 'member-avatar')}<div class="member-info"><div class="member-name">${esc(m.name)}${m.isYou ? '（你）' : ''}</div><div class="member-sub">${subtext}</div></div>${right}</div>`;
  }).join('');
  const newBanner = newInvite ? `<div class="invite-new"><strong>已生成 ${esc(newInvite.name)} 的邀请码</strong><span class="invite-code">${esc(newInvite.inviteCode)}</span><div class="invite-actions"><button class="btn soft small" type="button" data-copy-invite data-code="${esc(newInvite.inviteCode)}" data-name="${esc(newInvite.name)}">${icon('copy', 12)} 复制邀请信息</button></div></div>` : '';
  const modal = setModal(`<div class="modal-head"><div class="modal-title"><h2>邀请成员一起协作</h2><p>给成员生成一次性邀请码。对方在自己的电脑打开 Studio，点“加入项目”，填入 Hub 地址和邀请码即可。邀请码只用于成为项目成员。</p></div>${modalCloseButton()}</div>
    <div class="modal-body">
      ${newBanner}
      ${canManageMembers ? `<div class="invite-create"><input class="input" id="inv-name" placeholder="成员名字，例如 Bob" maxlength="60" /><button class="btn primary" id="inv-create" type="button">${icon('plus', 15)} 生成邀请</button></div>` : ''}
      <div class="field-label" style="margin-bottom:7px">项目成员</div>
      <div class="member-list">${membersHtml}</div>
      <div class="form-error hidden" id="inv-error"></div>
      <div class="info-box" style="margin-top:12px">Hub 地址：<span class="mono">${esc(hubUrl)}</span><br/>把 Hub 地址和邀请码一起发给队友。邀请默认 7 天有效，负责人/管理员可撤销或重新生成。角色：管理员可管包和成员并集成；审阅者可集成提交；成员可认领提交；只读仅查看。</div>
    </div>
    <div class="modal-foot">${project.viewerRole !== 'owner' ? `<button class="btn ghost" id="leave-project" type="button">退出项目</button>` : ''}<button class="btn ghost" type="button" data-modal-close>关闭</button></div>`);
  const errorEl = modal.querySelector('#inv-error');
  const createEl = modal.querySelector('#inv-create'); const nameEl = modal.querySelector('#inv-name');
  function setError(text) { errorEl.textContent = text || ''; errorEl.classList.toggle('hidden', !text); }
  if (createEl) {
    const submit = async () => {
      const name = nameEl.value.trim(); if (!name) { setError('请输入成员名字。'); return; }
      createEl.disabled = true; createEl.innerHTML = `${icon('refresh', 15)} 生成中…`;
      try {
        const result = await api('inviteMember', { projectId: project.id, name });
        state.project = result.project;
        renderView();
        openInviteModal({ newInvite: result.invite });
        toast('邀请码已生成。', 'success');
      } catch (error) { createEl.disabled = false; createEl.innerHTML = `${icon('plus', 15)} 生成邀请`; setError(errorLabel(error)); }
    };
    createEl.addEventListener('click', submit);
    nameEl.addEventListener('keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); void submit(); } });
  }
  modal.querySelectorAll('[data-copy-invite]').forEach((button) => button.addEventListener('click', async () => {
    await window.studio.copyText(inviteText(hubUrl, button.dataset.code));
    toast(`已复制邀请信息，发给 ${button.dataset.name} 即可。`, 'success');
  }));
  modal.querySelectorAll('[data-revoke-invite]').forEach((button) => button.addEventListener('click', async () => {
    button.disabled = true;
    try {
      const result = await api('revokeInvite', { projectId: project.id, memberId: button.dataset.memberId });
      state.project = result.project; renderView(); openInviteModal(); toast('已撤销该邀请，原邀请码立即失效。', 'success');
    } catch (error) { button.disabled = false; setError(errorLabel(error)); }
  }));
  modal.querySelectorAll('[data-renew-invite]').forEach((button) => button.addEventListener('click', async () => {
    button.disabled = true;
    try {
      const result = await api('renewInvite', { projectId: project.id, memberId: button.dataset.memberId });
      state.project = result.project; renderView(); openInviteModal({ newInvite: result.invite }); toast('已生成新的邀请码。', 'success');
    } catch (error) { button.disabled = false; setError(errorLabel(error)); }
  }));
  async function syncProject(result) {
    state.project = result.project;
    state.boot = await api('bootstrap');
    renderSidebar(); renderView();
  }
  modal.querySelectorAll('[data-role-select]').forEach((select) => select.addEventListener('change', async () => {
    const memberId = select.dataset.memberId;
    const previousRole = project.members.find((m) => m.id === memberId)?.role;
    select.disabled = true;
    try {
      const result = await api('changeMemberRole', { projectId: project.id, memberId, role: select.value });
      await syncProject(result);
      openInviteModal();
      toast(`成员角色已更新为${roleLabel(select.value)}。`, 'success');
    } catch (error) { select.disabled = false; if (previousRole) select.value = previousRole; setError(errorLabel(error)); }
  }));
  modal.querySelectorAll('[data-remove-member]').forEach((button) => button.addEventListener('click', async () => {
    const name = button.dataset.memberName || '';
    if (!window.confirm(`确定把 ${name} 移出项目？其未完成的认领/提交需要先处理。`)) return;
    button.disabled = true;
    try {
      const result = await api('removeMember', { projectId: project.id, memberId: button.dataset.memberId });
      await syncProject(result); openInviteModal(); toast(`已移除 ${name}。`, 'success');
    } catch (error) { button.disabled = false; setError(errorLabel(error)); }
  }));
  modal.querySelectorAll('[data-transfer-owner]').forEach((button) => button.addEventListener('click', async () => {
    const name = button.dataset.memberName || '';
    if (!window.confirm(`确定把项目负责人转让给 ${name}？变更为：你成为管理员，${name} 成为负责人。`)) return;
    button.disabled = true;
    try {
      const result = await api('transferOwnership', { projectId: project.id, memberId: button.dataset.memberId });
      await syncProject(result); openInviteModal(); toast(`已将负责人转让给 ${name}。`, 'success');
    } catch (error) { button.disabled = false; setError(errorLabel(error)); }
  }));
  const leaveEl = modal.querySelector('#leave-project');
  if (leaveEl) leaveEl.addEventListener('click', async () => {
    if (!window.confirm('确定退出该项目？退出后需要重新获得邀请才能回来。')) return;
    leaveEl.disabled = true;
    try {
      await api('leaveProject', { projectId: project.id });
      closeModal();
      state.boot = await api('bootstrap');
      state.view = 'dashboard'; state.project = null; state.projectSeq += 1; closeDrawer();
      renderSidebar(); renderView(); toast('已退出项目。', 'success');
    } catch (error) { leaveEl.disabled = false; setError(errorLabel(error)); }
  });
}

function buildTreeEntries(files) {
  const root = { dirs: new Map(), files: [] };
  for (const file of files) {
    const parts = String(file).split('/').filter(Boolean);
    let node = root;
    for (let i = 0; i < parts.length; i += 1) {
      const part = parts[i]; const isFile = i === parts.length - 1;
      if (isFile) node.files.push(part);
      else { if (!node.dirs.has(part)) node.dirs.set(part, { dirs: new Map(), files: [] }); node = node.dirs.get(part); }
    }
  }
  const out = [];
  const walk = (node, prefix, depth) => {
    for (const name of [...node.dirs.keys()].sort((a, b) => a.localeCompare(b))) {
      const p = prefix ? `${prefix}/${name}` : name;
      out.push({ path: p, kind: 'dir', name, depth });
      walk(node.dirs.get(name), p, depth + 1);
    }
    for (const name of [...node.files].sort((a, b) => a.localeCompare(b))) out.push({ path: prefix ? `${prefix}/${name}` : name, kind: 'file', name, depth });
  };
  walk(root, '', 0);
  return out;
}

function scopeIcons(scope) { return scope.endsWith('/') ? icon('folder', 11) : icon('file', 11); }

async function openPackageModal(packageId = null, preselectScope = null) {
  const project = state.project; if (!project) return;
  if (project.state !== 'ready') { toast('项目还没有完成上传，暂时不能划分范围。', 'error'); return; }
  const editing = packageId ? project.packages.find((p) => p.id === packageId) : null;
  if (packageId && !editing) return;
  if (editing && editing.state !== 'idle') { toast('只有待认领的工作包可以修改范围。', 'error'); return; }
  let tree = state.tree && state.tree.projectId === project.id ? state.tree : null;
  if (!tree) tree = await loadTreeFor(project.id);
  if (!tree) return;
  const files = tree.files || [];
  const entries = buildTreeEntries(files);
  const scopes = new Set(editing ? editing.write : (preselectScope ? [preselectScope] : []));
  const collapsedDirs = new Set();
  const otherPackages = project.packages.filter((p) => (!editing || p.id !== editing.id) && p.state !== 'integrated');
  function findOccupyingPackage(candidate, kind) {
    for (const other of otherPackages) {
      for (const w of other.write || []) {
        if (w === candidate) return other;
        if (w.endsWith('/') && candidate.startsWith(w)) return other;
        if (kind === 'dir' && w.startsWith(candidate)) return other;
      }
    }
    return null;
  }
  let query = '';
  const ownerDefault = editing ? editing.owner : project.viewerMemberId;
  const members = `<option value="" ${ownerDefault ? '' : 'selected'}>任何成员（不限）</option>` + project.members.map((m) => `<option value="${esc(m.id)}" ${ownerDefault === m.id ? 'selected' : ''}>${esc(m.name)}${m.isYou ? '（你）' : ''}${m.joined ? '' : ' · 未加入'}</option>`).join('');
  const harnessOptions = (state.boot?.harnesses || []).map((h) => `<option value="${esc(h.id)}" ${editing?.harness === h.id ? 'selected' : ''}>${esc(h.name)}${h.available ? '' : ' · 当前未检测到'}</option>`).join('');
  const depStateLabels = { idle: '待认领', claimed: '进行中', submitted: '待集成', integrated: '已集成' };
  const dependencyOptions = project.packages.filter((p) => !editing || p.id !== editing.id).map((p) => `<label style="display:flex;gap:6px;align-items:center;font-size:12px"><input type="checkbox" name="pkg-dep" value="${esc(p.id)}" ${editing?.dependsOn?.includes(p.id) ? 'checked' : ''} /><span>#${esc(p.id)} ${esc(p.title)} <span class="hint">· ${depStateLabels[p.state] || p.state}</span></span></label>`).join('') || `<span class="hint">暂无其他工作包可选。</span>`;
  const modal = setModal(`
    <div class="modal-head"><div class="modal-title"><h2>${editing ? '编辑修改区域' : '划分修改区域'}</h2><p>左侧折叠文件树直接标出已被其他工作包占用的锁定路径；右侧填写任务目标与自动验收门禁。</p></div>${modalCloseButton()}</div>
    <div class="modal-body scope-split-body">
      <div class="scope-tree-col">
        <div class="tree-toolbar"><input class="tree-search" id="scope-search" placeholder="筛选文件或目录…" autocomplete="off" /><span class="tree-note">${files.length} 文件</span></div>
        <div class="tree-list" id="scope-tree"></div>
        <div class="scope-tip">点目录 = 整棵子树；点文件 = 仅该文件。带锁标签的路径已被其他未集成工作包占用。</div>
      </div>
      <div class="scope-form-col">
        <div class="form-row">
          <div class="field"><label for="pkg-title">工作包标题</label><input class="input" id="pkg-title" value="${editing ? esc(editing.title) : ''}" placeholder="例如：补全登录接口的角色校验" maxlength="100" /></div>
          <div class="field"><label for="pkg-owner">负责人（谁可以认领）</label><select class="select" id="pkg-owner">${members}</select></div>
        </div>
        <div class="field"><label for="pkg-desc">要 Agent 做什么</label><textarea class="textarea" id="pkg-desc" rows="3" placeholder="说明目标、约束和接口要求。这段文字会直接进入派给本机 Agent 的任务提示。">${editing ? esc(editing.description) : ''}</textarea></div>
        <div class="scope-chips-box">
          <div class="scope-chips-head"><span class="field-label">已选可写范围（Write scope）</span><span class="scope-count" id="scope-count"></span></div>
          <div class="scope-chips editable" id="scope-chips"></div>
        </div>
        <div class="form-row">
          <div class="field"><label for="pkg-harness">此工作包使用的 Harness（可选）</label><select class="select" id="pkg-harness"><option value="">跟随本机 Studio 设置（默认）</option>${harnessOptions}</select><div class="hint">实际派发时会检查对应 Harness 在本机是否可用。</div></div>
          <div class="field"><label>前置依赖工作包（可多选）</label><div style="display:flex;flex-direction:column;gap:5px;margin-top:4px;max-height:92px;overflow:auto">${dependencyOptions}</div></div>
        </div>
        <div class="form-row">
          <div class="field"><label for="pkg-acceptance">验收命令（每行一条，可选）</label><textarea class="textarea" id="pkg-acceptance" rows="3" placeholder="node tests/auth.test.mjs&#10;npx tsc --noEmit">${editing ? esc(editing.acceptance.join('\n')) : ''}</textarea><div class="hint">Hub 会在隔离工作副本中运行这些命令；失败拒绝提交。</div></div>
          <div class="field"><label for="pkg-guidance">补充约束（可选）</label><textarea class="textarea" id="pkg-guidance" rows="3" placeholder="例如：不要改公共契约；遵循现有错误处理风格。">${editing ? esc(editing.guidance || '') : ''}</textarea></div>
        </div>
        <div class="form-error hidden" id="pkg-error"></div>
      </div>
    </div>
    <div class="modal-foot">
      ${editing ? `<button class="btn danger small left" id="pkg-delete" type="button">${icon('trash', 13)} 删除工作包</button>` : ''}
      <button class="btn ghost" type="button" data-modal-close>取消</button>
      <button class="btn primary" id="pkg-save" type="button">${icon('check', 15)} ${editing ? '保存修改' : '保存工作包'}</button>
    </div>`, { wide: true });
  const errorEl = modal.querySelector('#pkg-error');
  const treeEl = modal.querySelector('#scope-tree'); const chipsEl = modal.querySelector('#scope-chips'); const countEl = modal.querySelector('#scope-count');
  const searchEl = modal.querySelector('#scope-search'); const titleEl = modal.querySelector('#pkg-title'); const descEl = modal.querySelector('#pkg-desc'); const ownerEl = modal.querySelector('#pkg-owner'); const acceptanceEl = modal.querySelector('#pkg-acceptance'); const guidanceEl = modal.querySelector('#pkg-guidance'); const packageHarnessEl = modal.querySelector('#pkg-harness'); const saveEl = modal.querySelector('#pkg-save');
  function setError(text) { errorEl.textContent = text || ''; errorEl.classList.toggle('hidden', !text); }

  function isCoveredByDirectory(candidate) {
    return [...scopes].some((s) => s.endsWith('/') && candidate.startsWith(s) && candidate !== s);
  }
  function isHiddenByCollapsedDir(entryPath) {
    let idx = entryPath.indexOf('/');
    while (idx >= 0) {
      if (collapsedDirs.has(entryPath.slice(0, idx))) return true;
      idx = entryPath.indexOf('/', idx + 1);
    }
    return false;
  }
  function renderChips() {
    const list = [...scopes].sort();
    countEl.textContent = `${list.length} 项`;
    if (list.length === 0) { chipsEl.innerHTML = `<div class="chips-empty">还没有选范围。请从左侧文件树点选目录或文件。</div>`; return; }
    chipsEl.innerHTML = list.map((scope) => `<span class="scope-chip ${scope.endsWith('/') ? 'dir' : 'file'}" title="${esc(scope)}">${scopeIcons(scope)}<span>${esc(scope)}</span><button type="button" class="chip-remove" data-remove-scope="${esc(scope)}" aria-label="移除范围">${icon('x', 10)}</button></span>`).join('');
  }
  function renderTree() {
    const q = query.trim().toLowerCase();
    const hits = q ? entries.filter((e) => e.path.toLowerCase().includes(q)) : entries.filter((e) => !isHiddenByCollapsedDir(e.path));
    const limit = q ? 400 : 280;
    const shown = hits.slice(0, limit);
    let html = '';
    for (const entry of shown) {
      const candidate = entry.kind === 'dir' ? `${entry.path}/` : entry.path;
      const exact = scopes.has(candidate);
      const covered = !exact && isCoveredByDirectory(candidate);
      const occupiedBy = !exact && !covered ? findOccupyingPackage(candidate, entry.kind) : null;
      const isCollapsed = entry.kind === 'dir' && collapsedDirs.has(entry.path);
      const foldControl = entry.kind === 'dir'
        ? `<button class="tree-fold-dir" type="button" data-fold-dir="${esc(entry.path)}" title="${isCollapsed ? '展开目录' : '折叠目录'}">${isCollapsed ? '▸' : '▾'}</button>`
        : '<span class="tree-fold-spacer"></span>';
      const rowTitle = occupiedBy
        ? esc(`已被 #${occupiedBy.id}（${occupiedBy.title}）占用`)
        : (exact ? '点击移除这个范围' : (covered ? '已被上级目录范围包含' : '点击添加这个范围'));
      html += `<div class="tree-row ${exact ? 'selected' : ''} ${covered ? 'covered' : ''} ${occupiedBy ? 'occupied' : ''}" data-scope-entry="${esc(entry.path)}" data-scope-kind="${entry.kind}" style="--depth:${entry.depth}" title="${rowTitle}">${foldControl}<span class="tree-check">${exact || covered ? icon('check', 10) : (occupiedBy ? icon('lock', 9) : '')}</span><span class="tree-ico ${entry.kind}">${icon(entry.kind === 'dir' ? 'folder' : 'file', 13)}</span><span class="tree-name">${esc(entry.name)}</span>${occupiedBy ? `<span class="tree-owner-pill">#${esc(occupiedBy.id)}</span>` : ''}</div>`;
    }
    if (shown.length === 0) html += `<div class="tree-truncated">没有匹配的路径。</div>`;
    else if (hits.length > shown.length) html += `<div class="tree-truncated">仅有前 ${shown.length} 项符合条件；输入关键词可缩小范围。</div>`;
    treeEl.innerHTML = html;
  }
  treeEl.addEventListener('click', (event) => {
    const foldBtn = event.target.closest('[data-fold-dir]');
    if (foldBtn) {
      event.stopPropagation();
      const dir = foldBtn.dataset.foldDir;
      if (collapsedDirs.has(dir)) collapsedDirs.delete(dir); else collapsedDirs.add(dir);
      renderTree();
      return;
    }
    const row = event.target.closest('.tree-row'); if (!row) return;
    const entryPath = row.dataset.scopeEntry; const kind = row.dataset.scopeKind;
    const candidate = kind === 'dir' ? `${entryPath}/` : entryPath;
    if (scopes.has(candidate)) scopes.delete(candidate);
    else if (isCoveredByDirectory(candidate)) { toast('这个路径已被上级目录范围包含；要调整请先移除对应的上级目录。', 'info', 3000); return; }
    else {
      const occupiedBy = findOccupyingPackage(candidate, kind);
      if (occupiedBy) { toast(`路径与工作包 #${occupiedBy.id}（${occupiedBy.title}）的范围冲突，无法重复划域。`, 'error', 3600); return; }
      if (kind === 'dir') for (const s of [...scopes]) if (s.startsWith(candidate)) scopes.delete(s);
      scopes.add(candidate);
    }
    renderTree(); renderChips();
  });
  chipsEl.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-remove-scope]'); if (!btn) return;
    scopes.delete(btn.dataset.removeScope); renderTree(); renderChips();
  });
  searchEl.addEventListener('input', () => { query = searchEl.value; renderTree(); });
  renderTree(); renderChips();

  async function save() {
    setError('');
    const title = titleEl.value.trim();
    if (!title) { setError('请填写工作包标题。'); return; }
    if (scopes.size === 0) { setError('请至少选择一个文件或目录作为可修改范围。'); return; }
    const payload = {
      title, description: descEl.value.trim(), owner: ownerEl.value || null,
      write: [...scopes].sort(),
      acceptance: acceptanceEl.value.split(/\r?\n/).map((s) => s.trim()).filter(Boolean),
      guidance: guidanceEl.value.trim(),
      harness: packageHarnessEl.value || null,
      dependsOn: [...modal.querySelectorAll('input[name="pkg-dep"]:checked')].map((input) => input.value),
      ...(Number.isInteger(project.revision) ? { expectedRevision: project.revision } : {}),
    };
    saveEl.disabled = true; const previous = saveEl.innerHTML; saveEl.innerHTML = `${icon('refresh', 15)} 保存中…`;
    try {
      const result = editing
        ? await api('updatePackage', { projectId: project.id, packageId: editing.id, payload })
        : await api('createPackage', { projectId: project.id, payload });
      state.project = result.project; closeModal(); renderView(); toast(editing ? '工作包范围已更新。' : '工作包已创建，可以把修改区域派给本机 Agent 了。', 'success', 4200);
    } catch (error) { saveEl.disabled = false; saveEl.innerHTML = previous; setError(errorLabel(error)); }
  }
  saveEl.addEventListener('click', save);
  const deleteEl = modal.querySelector('#pkg-delete');
  if (deleteEl) deleteEl.addEventListener('click', async () => {
    if (!window.confirm(`确定删除工作包“${editing.title}”？`)) return;
    deleteEl.disabled = true;
    try { const result = await api('deletePackage', { projectId: project.id, packageId: editing.id, ...(Number.isInteger(project.revision) ? { expectedRevision: project.revision } : {}) }); state.project = result.project; closeModal(); renderView(); toast('工作包已删除。', 'success'); }
    catch (error) { deleteEl.disabled = false; setError(errorLabel(error)); }
  });
  titleEl.focus();
}

/* -------------------------- event delegation -------------------------- */

async function v5Navigate(nav) {
  if (!state.boot) { if (nav === 'dashboard') return; toast('正在连接 Hub，请稍候…', 'info'); return; }
  if (nav === 'dashboard') { await goHome(); }
  else if (nav === 'workspace') {
    if (state.view === 'project' && state.project) { viewRoot.scrollTop = 0; return; }
    const first = state.boot.projects?.[0];
    if (first) await openProject(first.id); else toast('还没有项目。请先上传项目或使用邀请码加入项目。', 'info');
  }
}

function flashViewSwitch() {
  const flick = document.getElementById('switch-flicker');
  if (!flick || state.reduced || prefersReducedMotion()) return;
  flick.classList.remove('is-on'); void flick.offsetWidth; flick.classList.add('is-on');
  clearTimeout(flashViewSwitch.timer);
  flashViewSwitch.timer = setTimeout(() => flick.classList.remove('is-on'), 420);
}

viewRoot.addEventListener('click', async (event) => {
  const target = event.target.closest('[data-action]');
  if (!target) return;
  const action = target.dataset.action;
  try {
    switch (action) {
      case 'go-home': await goHome(); break;
      case 'open-project': await openProject(target.dataset.id); break;
      case 'retry-boot': await bootApp(); break;
      case 'start-local-hub': {
        target.disabled = true; const result = await window.studio.startLocalHub();
        if (result.started) await bootApp(); else { toast('本机 Hub 没有启动成功，请检查端口是否被占用。', 'error', 5000); target.disabled = false; }
        break;
      }
      case 'new-project': await openProjectModal(); break;
      case 'join-project': openJoinModal(); break;
      case 'refresh': await refreshCurrent(); break;
      case 'new-package': await openPackageModal(null); break;
      case 'new-package-scope': await openPackageModal(null, target.dataset.scope || null); break;
      case 'edit-package': await openPackageModal(target.dataset.id); break;
      case 'invite': case 'open-invite': openInviteModal(); break;
      case 'run-task': await startTaskFlow(target.dataset.id); break;
      case 'view-run': openRunDrawer(target.dataset.id); break;
      case 'integrate': await integrateFlow(target.dataset.id); break;
      case 'sync-origin': await syncOriginFlow(); break;
      case 'show-origin': {
        const p = state.project?.localOrigin?.path;
        if (p) {
          const res = await window.studio.showItemInFolder(p);
          if (res && res.ok === false) toast(`无法打开目录：${p}`, 'error');
        }
        break;
      }
      case 'release-task': await releaseTaskFlow(target.dataset.id); break;
      case 'retry-task': await retryTaskFlow(target.dataset.id); break;
      case 'cancel-task': await cancelTaskFlow(target.dataset.id); break;
      case 'cycle-sort': {
        const order = ['recent', 'progress', 'name'];
        state.sort = order[(order.indexOf(state.sort) + 1) % order.length];
        renderDashboard();
        break;
      }
      case 'toggle-deck-mode': {
        state.deckMode = !state.deckMode;
        renderProject();
        toast(state.deckMode ? '已开启叠层滑条模式：任务过多时可上下叠加滑动' : '已切换为普通滚动模式', 'info', 2600);
        break;
      }
      case 'toggle-card-fold': {
        if (!state.project) break;
        const k = `${state.project.id}:${target.dataset.id}`;
        if (state.collapsedCards.has(k)) state.collapsedCards.delete(k); else state.collapsedCards.add(k);
        renderProject();
        break;
      }
      case 'toggle-lane-fold': {
        if (!state.project) break;
        const laneState = target.dataset.laneState;
        const pkgs = state.project.packages.filter((p) => p.state === laneState);
        const allFolded = pkgs.length > 0 && pkgs.every((p) => state.collapsedCards.has(`${state.project.id}:${p.id}`));
        pkgs.forEach((p) => {
          const k = `${state.project.id}:${p.id}`;
          if (allFolded) state.collapsedCards.delete(k); else state.collapsedCards.add(k);
        });
        renderProject();
        break;
      }
      case 'fold-integrated': {
        if (!state.project) break;
        const pkgs = state.project.packages.filter((p) => p.state === 'integrated');
        pkgs.forEach((p) => state.collapsedCards.add(`${state.project.id}:${p.id}`));
        renderProject();
        toast(pkgs.length ? `已折叠收纳 ${pkgs.length} 个已集成任务` : '当前没有已集成任务可折叠', 'info', 2200);
        break;
      }
      case 'toggle-fold-all': {
        if (!state.project) break;
        const pkgs = state.project.packages;
        const allFolded = pkgs.length > 0 && pkgs.every((p) => state.collapsedCards.has(`${state.project.id}:${p.id}`));
        pkgs.forEach((p) => {
          const k = `${state.project.id}:${p.id}`;
          if (allFolded) state.collapsedCards.delete(k); else state.collapsedCards.add(k);
        });
        renderProject();
        break;
      }
      case 'toast': toast(target.dataset.msg || '已经是最新状态。', 'info'); break;
      case 'open-command': openCommandPalette(); break;
      case 'open-settings': if (state.boot) openSettingsModal(); else toast('正在连接 Hub，请稍候…', 'info'); break;
      default: break;
    }
  } catch (error) { toast(errorLabel(error), 'error', 6000); }
});

document.addEventListener('click', (event) => {
  const nav = event.target.closest('[data-nav]');
  if (nav) { event.preventDefault(); void v5Navigate(nav.dataset.nav); return; }
  const wsTab = event.target.closest('[data-ws-tab]');
  if (wsTab) {
    const next = wsTab.dataset.wsTab || 'board';
    if (state.wsTab !== next) { state.wsTab = next; flashViewSwitch(); renderProject(); }
    return;
  }
  const filter = event.target.closest('[data-filter]');
  if (filter) { state.filter = filter.dataset.filter || 'all'; flashViewSwitch(); renderDashboard(); return; }
  if (viewRoot.contains(event.target)) return;
  const actionEl = event.target.closest('[data-action]');
  if (!actionEl) return;
  const action = actionEl.dataset.action;
  if (action === 'open-settings') { if (state.boot) openSettingsModal(); else toast('正在连接 Hub，请稍候…', 'info'); }
  else if (action === 'invite' || action === 'open-invite') { if (state.boot) openInviteModal(); else toast('正在连接 Hub，请稍候…', 'info'); }
  else if (action === 'open-command') openCommandPalette();
  else if (action === 'open-project') { void openProject(actionEl.dataset.id); }
  else if (action === 'open-sidebar-task') {
    const pid = actionEl.dataset.projectId;
    const pkgId = actionEl.dataset.packageId;
    if (pid && pkgId) {
      void (async () => {
        if (state.view !== 'project' || state.project?.id !== pid) await openProject(pid);
        if (state.project?.id === pid) openRunDrawer(pkgId);
        renderSidebar();
      })();
    }
  }
  else if (action === 'pick-workspace-root') {
    void (async () => {
      try {
        const picked = await window.studio.pickFolder({ title: '选择或新建默认任务制作文件夹（建议非 C 盘）' });
        if (!picked || picked.canceled || !picked.path) return;
        const result = await api('updateProfile', { workspaceRoot: picked.path });
        state.boot = result;
        renderSidebar();
        toast(`默认任务制作目录已设为：${picked.path}`, 'success', 4200);
      } catch (error) {
        toast(`设置目录失败：${errorLabel(error)}`, 'error', 5000);
      }
    })();
  }
  else if (action === 'new-project') { if (state.boot) void openProjectModal(); else toast('正在连接 Hub，请稍候…', 'info'); }
  else if (action === 'toggle-theme') toggleThemeMode();
  else if (action === 'toggle-motion') toggleMotionMode();
  else if (action === 'toast') toast(actionEl.dataset.msg || '已经是最新状态。', 'info');
});

document.addEventListener('change', async (event) => {
  if (event.target?.id === 'sidebar-harness-select') {
    const nextHarness = event.target.value;
    event.target.disabled = true;
    try {
      const result = await api('updateProfile', { harness: nextHarness });
      state.boot = result;
      renderSidebar();
      if (state.view === 'project' && state.project) renderProject();
      toast(`已切换本机默认 Harness：${result.agent?.label || nextHarness}`, 'success', 2800);
    } catch (error) {
      toast(`切换 Harness 失败：${errorLabel(error)}`, 'error', 5000);
      renderSidebar();
    }
  }
});

document.getElementById('scopemap-search')?.addEventListener('input', (event) => {
  state.scopeMapQuery = event.target.value || '';
  renderScopeMap();
});

/* -------------------------- command palette -------------------------- */

function commandCatalog() {
  const base = [
    { id: 'dashboard', label: '打开协同总览', sub: 'VIEW 01 · 总览 / 项目档案', key: '1', icon: 'grid', run: () => v5Navigate('dashboard') },
    { id: 'workspace', label: '打开项目工作台', sub: 'VIEW 02 · 看板 / 任务 / 运行', key: '2', icon: 'archive', run: () => v5Navigate('workspace') },
    { id: 'new', label: '上传新项目', sub: 'PROJECT · Git 仓库上传到 Hub', key: 'U', icon: 'upload', run: () => openProjectModal() },
    { id: 'join', label: '用邀请码加入项目', sub: 'PROJECT · JOIN WITH INVITE', key: 'J', icon: 'user-plus', run: () => openJoinModal() },
    { id: 'settings', label: '打开系统设置', sub: 'SYSTEM CONFIG · Harness / 并发 / 账号 / 更新', key: 'S', icon: 'settings', run: () => openSettingsModal() },
  ];
  for (const p of (state.boot?.projects || [])) {
    const st = v5ProjectStats(p);
    base.push({ id: `prj:${p.id}`, label: `打开项目 · ${p.name}`, sub: `PROJECT · 已集成 ${st.integrated}/${st.total} · ${roleLabel(p.role)}`, key: '↵', icon: 'archive', run: () => openProject(p.id) });
  }
  if (state.project) {
    base.push({ id: 'ws-scopemap', label: state.wsTab === 'scopemap' ? '切回任务看板' : '查看范围地图（Scope Map）', sub: 'WORKSPACE · 仓库写入归属全景', key: 'M', icon: 'layers', run: () => { state.wsTab = state.wsTab === 'scopemap' ? 'board' : 'scopemap'; flashViewSwitch(); renderProject(); } });
    base.push({ id: 'fold-done', label: '折叠全部已集成任务', sub: 'BOARD · 收纳已完成卡片', key: 'F', icon: 'layers', run: () => { state.project.packages.filter((p) => p.state === 'integrated').forEach((p) => state.collapsedCards.add(`${state.project.id}:${p.id}`)); renderProject(); } });
    base.push({ id: 'toggle-deck', label: state.deckMode ? '关闭叠层滑条模式' : '开启叠层滑条模式', sub: 'BOARD · 任务过多时上下叠加滑动', key: 'D', icon: 'layers', run: () => { state.deckMode = !state.deckMode; renderProject(); } });
  }
  base.push({ id: 'toggle-theme', label: state.theme === 'dark' ? '切换为浅色纸感主题' : '切换为深色夜间主题', sub: 'THEME · OVERLINK Light Paper / Night Graphite', key: 'T', icon: 'settings', run: () => toggleThemeMode() });
  return base;
}
function renderCommandList(query = '') {
  const q = String(query).toLowerCase().trim();
  const all = commandCatalog();
  const list = all.filter((c) => !q || `${c.label} ${c.sub} ${c.id}`.toLowerCase().includes(q));
  state.commandItems = list; state.commandFiltered = list;
  if (state.commandIndex >= list.length) state.commandIndex = Math.max(0, list.length - 1);
  const countEl = document.getElementById('cmd-count');
  if (countEl) countEl.textContent = `${String(list.length).padStart(2, '0')} / ${String(all.length).padStart(2, '0')}`;
  const host = document.getElementById('cmd-list'); if (!host) return;
  host.innerHTML = list.length ? list.map((c, i) => `<button class="cmd-item ${i === state.commandIndex ? 'is-selected' : ''}" type="button" role="option" aria-selected="${i === state.commandIndex}" data-cmd-index="${i}">
    <span class="cmd-index">${String(i + 1).padStart(2, '0')}</span><span class="cmd-copy"><b>${esc(c.label)}</b><small>${esc(c.sub)}</small></span><span class="cmd-key">${esc(c.key)}</span></button>`).join('') : '<div class="cmd-empty">没有匹配的指令。<br>试试“项目”、“设置”或“邀请”。</div>';
}
function openCommandPalette() {
  if (state.commandOpen) return;
  if (!state.boot) { toast('正在连接 Hub，请稍候…', 'info'); return; }
  state.commandOpen = true; state.commandIndex = 0;
  const layer = document.getElementById('cmd-layer'); const input = document.getElementById('cmd-input');
  if (!layer || !input) return;
  layer.classList.add('is-open'); layer.setAttribute('aria-hidden', 'false'); input.value = ''; renderCommandList('');
  requestAnimationFrame(() => input.focus({ preventScroll: true }));
}
function closeCommandPalette() {
  if (!state.commandOpen) return;
  state.commandOpen = false;
  const layer = document.getElementById('cmd-layer'); layer?.classList.remove('is-open'); layer?.setAttribute('aria-hidden', 'true');
}
function executeCommand(index) {
  const command = state.commandItems[index]; if (!command) return;
  closeCommandPalette(); command.run();
}
document.getElementById('cmd-input')?.addEventListener('input', (event) => { state.commandIndex = 0; renderCommandList(event.target.value); });
document.getElementById('cmd-layer')?.addEventListener('click', (event) => {
  if (event.target.closest('[data-close-command]')) { closeCommandPalette(); return; }
  const item = event.target.closest('[data-cmd-index]'); if (item) executeCommand(Number(item.dataset.cmdIndex));
});

/* -------------------------- theme & reduced motion preference -------------------------- */
function applyTheme(nextTheme, { persist = false } = {}) {
  state.theme = nextTheme === 'dark' ? 'dark' : 'light';
  document.documentElement.setAttribute('data-theme', state.theme);
  const btn = document.getElementById('btn-toggle-theme');
  if (btn) btn.textContent = state.theme === 'dark' ? '☾ 深色夜间' : '☀ 浅色纸感';
  if (persist) { try { localStorage.setItem('agentlink_theme', state.theme); } catch { /* ignore */ } }
  drawAether(performance.now());
  drawAetherFx(performance.now());
  if (state.view === 'dashboard') drawField(performance.now());
}

function toggleThemeMode() {
  applyTheme(state.theme === 'dark' ? 'light' : 'dark', { persist: true });
  toast(state.theme === 'dark' ? '已切换为深色夜间主题（保留全部 V5 动效）' : '已切换为浅色纸感主题', 'info', 2200);
}

function applyMotion(reduced, { persist = false } = {}) {
  state.reduced = Boolean(reduced);
  document.body.dataset.motion = state.reduced ? 'reduce' : 'full';
  const btn = document.getElementById('btn-toggle-motion');
  if (btn) btn.textContent = state.reduced ? '✦ 动效: 减弱' : '✦ 动效: 开';
  if (persist) { try { localStorage.setItem('agentlink_motion', state.reduced ? 'reduce' : 'full'); } catch { /* ignore */ } }
  if (state.reduced) { stopAether(); stopField(); drawAether(performance.now()); drawAetherFx(performance.now()); drawField(performance.now()); }
  else { startAether(); if (state.view === 'dashboard') startField(); }
}

function toggleMotionMode() {
  applyMotion(!state.reduced, { persist: true });
  toast(state.reduced ? '已切换为减弱动态模式' : '已恢复完整 V5 动态效果', 'info', 2200);
}

function initV5Extras() {
  let savedTheme = 'light';
  let savedMotion = null;
  try {
    savedTheme = localStorage.getItem('agentlink_theme') || 'light';
    savedMotion = localStorage.getItem('agentlink_motion');
  } catch { /* ignore */ }
  state.reduced = savedMotion ? savedMotion === 'reduce' : reducedMotionQuery.matches;
  applyTheme(savedTheme, { persist: false });
  applyMotion(state.reduced, { persist: false });
  reducedMotionQuery.addEventListener?.('change', () => {
    try { if (localStorage.getItem('agentlink_motion')) return; } catch { /* ignore */ }
    applyMotion(reducedMotionQuery.matches, { persist: false });
  });
  bindField(); startAether();
  setTimeout(() => { resizeAether(); if (state.view === 'dashboard') startField(); }, 260);
}

document.addEventListener('keydown', (event) => {
  if ((event.key === 'Enter' || event.key === ' ') && event.target.closest?.('.project-card')) {
    const card = event.target.closest('.project-card');
    event.preventDefault();
    if (!state.commandOpen && !modalRoot.firstElementChild) void openProject(card.dataset.id || card.dataset.project);
    return;
  }
  if (state.commandOpen) {
    const cmdQuery = document.getElementById('cmd-input')?.value || '';
    if (event.key === 'Escape') { closeCommandPalette(); return; }
    if (event.key === 'ArrowDown') { state.commandIndex = Math.min(state.commandItems.length - 1, state.commandIndex + 1); renderCommandList(cmdQuery); event.preventDefault(); return; }
    if (event.key === 'ArrowUp') { state.commandIndex = Math.max(0, state.commandIndex - 1); renderCommandList(cmdQuery); event.preventDefault(); return; }
    if (event.key === 'Enter') { executeCommand(state.commandIndex); event.preventDefault(); return; }
  }
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); if (state.commandOpen) closeCommandPalette(); else openCommandPalette(); return; }
  if (event.key !== 'Escape') return;
  if (modalRoot.firstElementChild) closeModal();
  else if (state.drawerOpen) closeDrawer();
  else if (state.commandOpen) closeCommandPalette();
});

window.studio.onEvent(handleStudioEvent);

/* -------------------------- init -------------------------- */

function hydrateStaticIcons() {
  document.querySelectorAll('[data-icon]').forEach((el) => { el.innerHTML = icon(el.dataset.icon, 18); });
}

  // ──────────────────────────────────────────────────────────────────────────
  // V3 kinetic field: quantised signal traces, crisp reticles, hard-edge link map
  // ──────────────────────────────────────────────────────────────────────────
  const aether = {
    canvas: $('#aether-canvas'), ctx: null, raf: 0, active: false, t0: 0, w: 0, h: 0, dpr: 1, ticks: [],
    fx: $('#aether-fx'), fxctx: null, fw: 0, fh: 0, fdpr: 1, fxTicks: [],
    traces: [
      { base: 0.35, amp: 36, freq: 0.73, speed: 0.82, phase: 0.4, alpha: 0.26, steps: 12, pulses: 3 },
      { base: 0.63, amp: 48, freq: 0.56, speed: -0.7, phase: 2.1, alpha: 0.205, steps: 16, pulses: 4 },
      { base: 0.865, amp: 26, freq: 0.9, speed: 0.64, phase: 4.2, alpha: 0.155, steps: 9, pulses: 3 },
    ],
  };

  function resizeAether() {
    if (!aether.canvas) return;
    aether.w = window.innerWidth;
    aether.h = window.innerHeight;
    aether.dpr = Math.min(2, window.devicePixelRatio || 1);
    aether.canvas.width = Math.round(aether.w * aether.dpr);
    aether.canvas.height = Math.round(aether.h * aether.dpr);
    aether.ctx = aether.canvas.getContext('2d');
    aether.ticks = Array.from({ length: 18 }, (_, i) => ({
      x: 0.04 + Math.random() * 0.92, y: Math.random(), v: 0.8 + Math.random() * 2.2, big: i % 4 === 0,
    }));
    if (aether.fx) {
      const fr = aether.fx.getBoundingClientRect();
      aether.fw = Math.max(10, fr.width);
      aether.fh = Math.max(10, fr.height);
      aether.fdpr = Math.min(2, window.devicePixelRatio || 1);
      aether.fx.width = Math.round(aether.fw * aether.fdpr);
      aether.fx.height = Math.round(aether.fh * aether.fdpr);
      aether.fxctx = aether.fx.getContext('2d');
      aether.fxTicks = Array.from({ length: 18 }, (_, i) => ({
        x: 0.035 + Math.random() * 0.93, y: Math.random(), v: 1.2 + Math.random() * 2.2, big: i % 4 === 0, tone: i % 3,
      }));
    }
    drawAether(performance.now());
    drawAetherFx(performance.now());
  }

  function drawAether(now) {
    const ctx = aether.ctx;
    if (!ctx) return;
    const w = aether.w, h = aether.h;
    const t = aether.t0 ? (now - aether.t0) / 1000 : 3;
    const dark = state.theme === 'dark';
    const ink = (a) => dark ? `rgba(235,244,238,${a})` : `rgba(8,12,12,${a})`;
    const gold = (a) => dark ? `rgba(245,230,0,${a})` : `rgba(108,98,0,${a})`;
    ctx.setTransform(aether.dpr, 0, 0, aether.dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    // static vertical rule field, like an instrument's backplane
    ctx.lineWidth = 1;
    for (let i = 1; i < 16; i++) {
      const x = Math.round((w * i) / 16) + 0.5;
      ctx.strokeStyle = i % 4 === 0 ? gold(0.075) : ink(0.04);
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
      ctx.stroke();
    }
    // telemetry ticks living behind the translucent command rail
    if (!state.reduced) {
      for (let k = 0; k < 5; k++) {
        const yy = h * (0.335 + k * 0.092) + Math.sin(t * 0.65 + k * 1.4) * 5;
        ctx.strokeStyle = k === 2 ? 'rgba(15,123,119,0.3)' : gold(0.22);
        ctx.beginPath();
        ctx.moveTo(32, yy);
        ctx.lineTo(164, yy);
        ctx.stroke();
        const u = (((t * (0.06 + k * 0.006) + k * 0.27) % 1) + 1) % 1;
        const xx = 36 + u * 122;
        ctx.fillStyle = k % 2 ? 'rgba(15,123,119,0.3)' : gold(0.28);
        ctx.fillRect(xx, yy - 3, k % 2 ? 9 : 6, 3);
        ctx.fillStyle = ink(0.16);
        ctx.fillRect(164 - k * 12, yy - 2, 1, 5);
      }
    }
    // small telemetry ticks at the right rim
    ctx.strokeStyle = gold(0.24);
    for (let i = 0; i < 18; i++) {
      const yy = h * (0.1 + i * 0.048);
      const len = i % 4 === 0 ? 19 : 8;
      ctx.beginPath();
      ctx.moveTo(w - 18 - len, Math.round(yy) + 0.5);
      ctx.lineTo(w - 18, Math.round(yy) + 0.5);
      ctx.stroke();
    }
    if (!state.reduced) {
      for (const dot of aether.ticks) {
        const yy = (((dot.y * h + t * dot.v) % h) + h) % h;
        const size = dot.big ? 4 : 2;
        ctx.fillStyle = dot.big ? gold(0.2) : ink(0.1);
        ctx.fillRect(Math.round(dot.x * w), Math.round(yy), size, size);
      }
    }
  }

  function quantTrace(r, u, t, h) {
    const raw = Math.sin(u * Math.PI * 2 * r.freq + t * r.speed + r.phase)
      + 0.34 * Math.sin(u * Math.PI * 2 * r.freq * 2.4 - t * r.speed * 0.62 + r.phase * 1.3);
    const norm = clamp(raw / 1.34, -1, 1);
    return h * r.base + (Math.round(norm * r.steps) / r.steps) * r.amp;
  }

  function drawAetherFx(now) {
    const ctx = aether.fxctx;
    if (!ctx) return;
    const w = aether.fw, h = aether.fh;
    const t = aether.t0 ? (now - aether.t0) / 1000 : 3;
    const reduced = state.reduced;
    const dark = state.theme === 'dark';
    const ink = (a) => dark ? `rgba(235,244,238,${a})` : `rgba(8,12,12,${a})`;
    ctx.setTransform(aether.fdpr, 0, 0, aether.fdpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    // large fixed measuring reticle behind the archive
    const rcx = w * 0.81, rcy = h * 0.63, rr = Math.min(w, h) * 0.345;
    ctx.save();
    ctx.lineWidth = 1;
    ctx.strokeStyle = ink(0.065);
    ctx.beginPath();
    ctx.arc(rcx, rcy, rr, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([2, 10]);
    ctx.beginPath();
    ctx.arc(rcx, rcy, rr * 0.74, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.strokeStyle = ink(0.14);
    for (let i = 0; i < 24; i++) {
      const a = (i * Math.PI) / 12;
      const r0 = rr * 0.9, r1 = rr * (i % 6 === 0 ? 1.045 : 0.96);
      ctx.beginPath();
      ctx.moveTo(rcx + Math.cos(a) * r0, rcy + Math.sin(a) * r0);
      ctx.lineTo(rcx + Math.cos(a) * r1, rcy + Math.sin(a) * r1);
      ctx.stroke();
    }
    const ang = reduced ? 0.52 : t * 0.3;
    ctx.strokeStyle = ink(0.22);
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.arc(rcx, rcy, rr * 0.5, ang, ang + 0.62);
    ctx.stroke();
    const ex = rcx + Math.cos(ang) * rr * 0.5, ey = rcy + Math.sin(ang) * rr * 0.5;
    ctx.fillStyle = ink(0.5);
    ctx.fillRect(ex - 2, ey - 2, 4, 4);
    ctx.fillStyle = dark ? 'rgba(245,230,0,0.9)' : 'rgba(108,98,0,0.9)';
    ctx.fillRect(ex - 1, ey - 1, 2, 2);
    ctx.restore();

    // quantised signal traces: 1px staircase lines with hard square pulses
    for (const r of aether.traces) {
      ctx.save();
      ctx.beginPath();
      let first = true;
      for (let x = -24; x <= w + 24; x += 6) {
        const y = quantTrace(r, x / w, t, h);
        if (first) { ctx.moveTo(x, y); first = false; } else ctx.lineTo(x, y);
      }
      ctx.lineJoin = 'miter';
      ctx.lineWidth = 1;
      ctx.strokeStyle = ink(r.alpha);
      ctx.stroke();

      ctx.beginPath();
      first = true;
      for (let x = -24; x <= w + 24; x += 6) {
        const y = quantTrace(r, x / w, t, h) + 7;
        if (first) { ctx.moveTo(x, y); first = false; } else ctx.lineTo(x, y);
      }
      ctx.setLineDash([2, 7]);
      ctx.strokeStyle = ink(r.alpha * 0.36);
      ctx.stroke();
      ctx.setLineDash([]);

      if (!reduced) {
        for (let s = 0; s < r.pulses; s++) {
          const direction = s % 2 ? -1 : 1;
          const u = (((t * (0.06 + s * 0.011) * direction + s * 0.37 + r.phase * 0.11) % 1) + 1) % 1;
          const x = 50 + u * (w - 100);
          const y = quantTrace(r, x / w, t, h);
          ctx.strokeStyle = ink(r.alpha * 0.85);
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(x - 20 * direction, y);
          ctx.lineTo(x + 8 * direction, y);
          ctx.stroke();
          ctx.fillStyle = s % 3 === 1 ? 'rgba(67,224,232,0.58)' : s % 3 === 2 ? 'rgba(255,106,61,0.58)' : 'rgba(245,230,0,0.58)';
          ctx.fillRect(x - 4, y - 2, 8, 4);
          ctx.strokeStyle = ink(0.18);
          ctx.strokeRect(x - 4.5, y - 2.5, 9, 5);
        }
      }
      ctx.restore();
    }

    if (!reduced) {
      for (const dot of aether.fxTicks) {
        const x = Math.round(dot.x * w) + 0.5;
        const y = Math.round((((dot.y * h + t * dot.v) % h) + h) % h) + 0.5;
        const len = dot.big ? 5 : 3;
        ctx.strokeStyle = dot.big ? ink(0.42) : ink(0.22);
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x - len, y); ctx.lineTo(x + len, y);
        ctx.moveTo(x, y - len); ctx.lineTo(x, y + len);
        ctx.stroke();
        if (dot.big) {
          ctx.fillStyle = dot.tone === 1 ? 'rgba(15,123,119,0.46)' : dot.tone === 2 ? 'rgba(255,106,61,0.46)' : 'rgba(108,98,0,0.42)';
          ctx.fillRect(x - 2, y - 2, 4, 4);
        }
      }
    }
  }

  function aetherLoop(now) {
    if (!aether.active) return;
    drawAether(now);
    drawAetherFx(now);
    aether.raf = requestAnimationFrame(aetherLoop);
  }

  function startAether() {
    if (!aether.canvas) return;
    if (!aether.ctx) resizeAether();
    if (aether.active) return;
    if (state.reduced || document.hidden) { drawAether(performance.now()); drawAetherFx(performance.now()); return; }
    if (!aether.t0) aether.t0 = performance.now();
    aether.active = true;
    aether.raf = requestAnimationFrame(aetherLoop);
  }

  function stopAether() {
    aether.active = false;
    if (aether.raf) cancelAnimationFrame(aether.raf);
    aether.raf = 0;
  }

  const field = {
    canvas: $('#link-canvas'), ctx: null, raf: 0, active: false, startedAt: 0, w: 0, h: 0, dpr: 1,
    px: 0, py: 0, tx: 0, ty: 0, ro: null, hero: $('.hero'),
    nodes: [
      { id: 'DSH', label: 'DSH / AGENT', sub: 'READY', orbit: 0, angle: -2.36, speed: 0.27, phase: 0.4 },
      { id: 'CC', label: 'CC / YOU', sub: 'LINKED', orbit: 0, angle: -0.74, speed: 0.2, phase: 2.1 },
      { id: 'CZ', label: 'CZ', sub: 'LINKED', orbit: 1, angle: 1.17, speed: 0.23, phase: 4.0 },
      { id: 'LK', label: 'LK', sub: 'RUNNING', orbit: 1, angle: 2.45, speed: 0.28, phase: 5.6, cyan: true },
    ],
  };

  function canvasDpr() { return Math.min(2, window.devicePixelRatio || 1); }

  function resizeField() {
    const c = field.canvas;
    if (!c) return;
    const rect = c.getBoundingClientRect();
    if (rect.width < 10 || rect.height < 10) return;
    field.w = rect.width;
    field.h = rect.height;
    field.dpr = canvasDpr();
    c.width = Math.round(rect.width * field.dpr);
    c.height = Math.round(rect.height * field.dpr);
    field.ctx = c.getContext('2d');
    drawField(performance.now());
  }

  function orbitPoint(orbit, angle) {
    const ex = orbit.rx * Math.cos(angle), ey = orbit.ry * Math.sin(angle);
    const c = Math.cos(orbit.rot), s = Math.sin(orbit.rot);
    return { x: ex * c - ey * s, y: ex * s + ey * c };
  }

  function drawPulseSquare(ctx, x, y, size, color = 'rgb(245,230,0)') {
    ctx.fillStyle = color;
    ctx.fillRect(x - size / 2, y - size / 2, size, size);
    ctx.strokeStyle = 'rgba(8,12,12,0.9)';
    ctx.lineWidth = 1;
    ctx.strokeRect(x - size / 2 - 0.5, y - size / 2 - 0.5, size + 1, size + 1);
  }

  function drawField(now) {
    const ctx = field.ctx;
    if (!ctx || field.w < 10) return;
    const w = field.w, h = field.h;
    const t = field.startedAt ? (now - field.startedAt) / 1000 : 6.4;
    const reduced = state.reduced;
    const ox = reduced ? 0 : field.px;
    const oy = reduced ? 0 : field.py;
    ctx.setTransform(field.dpr, 0, 0, field.dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const cx = w * 0.485 + ox * 4.5;
    const cy = h * 0.515 + oy * 3.5;
    const base = Math.min(w, h * 1.66) * 0.265;
    const orbits = [
      { rx: Math.min(w * 0.335, base * 1.68), ry: base * 0.49, rot: 0.17 },
      { rx: Math.min(w * 0.25, base * 1.26), ry: base * 0.59, rot: -0.42 },
    ];
    const dark = state.theme === 'dark';
    const ink = (a) => dark ? `rgba(235,244,238,${a})` : `rgba(8,12,12,${a})`;
    const signal = 'rgb(245,230,0)';
    const cyan = 'rgb(67,224,232)';
    const orange = 'rgb(255,106,61)';

    // crosshair scale behind everything
    ctx.save();
    ctx.strokeStyle = ink(0.09);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(24, cy); ctx.lineTo(cx - 62, cy);
    ctx.moveTo(cx + 62, cy); ctx.lineTo(w - 24, cy);
    ctx.moveTo(cx, 22); ctx.lineTo(cx, cy - 62);
    ctx.moveTo(cx, cy + 62); ctx.lineTo(cx, h - 22);
    ctx.stroke();
    for (let i = 0; i < 9; i++) {
      const d = 32 + i * 20;
      ctx.beginPath();
      ctx.moveTo(cx - d, cy - 3); ctx.lineTo(cx - d, cy + 3);
      ctx.moveTo(cx + d, cy - 3); ctx.lineTo(cx + d, cy + 3);
      ctx.stroke();
    }
    ctx.restore();

    // orbit rails: 1px ellipses with drifting dashed overlays + small square markers
    for (let oi = 0; oi < orbits.length; oi++) {
      const o = orbits[oi];
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(o.rot);
      ctx.strokeStyle = ink(oi === 0 ? 0.3 : 0.23);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.ellipse(0, 0, o.rx, o.ry, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([2, 7]);
      ctx.lineDashOffset = reduced ? 0 : (oi === 0 ? -t * 44 : t * 35);
      ctx.strokeStyle = ink(0.22);
      ctx.beginPath();
      ctx.ellipse(0, 0, o.rx + (oi ? 4 : -4), o.ry + (oi ? 3 : -3), 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();
      if (!reduced) {
        const ang = t * (oi ? 0.36 : -0.3) + (oi ? 1.7 : 0.5);
        const p = orbitPoint(o, ang);
        ctx.fillStyle = oi === 0 ? signal : cyan;
        ctx.fillRect(Math.round(cx + p.x) - 2, Math.round(cy + p.y) - 2, 4, 4);
        ctx.strokeStyle = ink(0.6);
        ctx.strokeRect(Math.round(cx + p.x) - 2.5, Math.round(cy + p.y) - 2.5, 5, 5);
      }
    }

    // rotating crosshair reticle
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(reduced ? 0.4 : t * 0.46);
    ctx.strokeStyle = ink(0.42);
    ctx.lineWidth = 1;
    ctx.strokeRect(-32, -32, 64, 64);
    ctx.fillStyle = ink(0.56);
    for (const [sx, sy] of [[-32, -32], [32, -32], [32, 32], [-32, 32]]) {
      ctx.fillRect(sx - 2, sy - 2, 4, 4);
    }
    ctx.restore();

    // nodes on their rails
    const nodePoints = field.nodes.map((n, i) => {
      const o = orbits[n.orbit];
      const ang = n.angle + (reduced ? 0 : t * n.speed);
      const p = orbitPoint(o, ang);
      return {
        ...n,
        px: cx + p.x + ox * (i % 2 ? 2 : -1.5),
        py: cy + p.y + oy * (i % 2 ? -1.6 : 2) + (reduced ? 0 : Math.sin(t * 1.5 + n.phase) * 1.7),
      };
    });

    // straight hard links, measurement ticks, and fast square packets
    for (let i = 0; i < nodePoints.length; i++) {
      const n = nodePoints[i];
      const dx = n.px - cx, dy = n.py - cy;
      const len = Math.hypot(dx, dy) || 1;
      const ux = dx / len, uy = dy / len;
      const startX = n.px - ux * 15, startY = n.py - uy * 15;
      const endX = cx + ux * 23, endY = cy + uy * 23;
      ctx.strokeStyle = ink(0.32);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(startX, startY);
      ctx.lineTo(endX, endY);
      ctx.stroke();
      // midpoint measurement ticks
      for (const f of [0.34, 0.66]) {
        const mx = startX + (endX - startX) * f, my = startY + (endY - startY) * f;
        ctx.beginPath();
        ctx.moveTo(mx - uy * 4, my + ux * 4);
        ctx.lineTo(mx + uy * 4, my - ux * 4);
        ctx.stroke();
      }
      const phaseBase = reduced ? 0.32 : t * 0.58 + i * 0.21;
      for (let dir = 0; dir < 2; dir++) {
        for (let k = 0; k < 2; k++) {
          let u = (((phaseBase + dir * 0.5 + k * 0.49) % 1) + 1) % 1;
          if (dir === 1) u = 1 - u;
          u = 0.08 + u * 0.84;
          const px = n.px + (cx - n.px) * u;
          const py = n.py + (cy - n.py) * u;
          const tx = px + ux * 26 * (dir ? -1 : 1);
          const ty = py + uy * 26 * (dir ? -1 : 1);
          ctx.strokeStyle = ink(0.28);
          ctx.beginPath();
          ctx.moveTo(px, py);
          ctx.lineTo(tx, ty);
          ctx.stroke();
          const pulseColor = dir === 0 ? (i % 2 ? cyan : signal) : (k === 0 ? orange : signal);
          drawPulseSquare(ctx, px, py, 5, pulseColor);
        }
      }
    }

    // hub: signal-yellow diamond with precise rotating framing
    ctx.save();
    ctx.translate(cx, cy);
    if (!reduced) {
      for (let k = 0; k < 2; k++) {
        const p = (t * 0.55 + k * 0.5) % 1;
        const r = 27 + p * 37;
        ctx.save();
        ctx.rotate(Math.PI / 4);
        ctx.strokeStyle = ink(0.26 * (1 - p));
        ctx.lineWidth = 1;
        ctx.strokeRect(-r, -r, r * 2, r * 2);
        ctx.restore();
      }
    }
    ctx.save();
    ctx.rotate(reduced ? 0 : t * 0.5);
    ctx.strokeStyle = ink(0.38);
    ctx.lineWidth = 1;
    ctx.strokeRect(-29, -29, 58, 58);
    ctx.fillStyle = ink(0.62);
    for (const [sx, sy] of [[-29, -29], [29, -29], [29, 29], [-29, 29]]) ctx.fillRect(sx - 2, sy - 2, 4, 4);
    ctx.restore();
    ctx.save();
    ctx.rotate(Math.PI / 4);
    ctx.fillStyle = signal;
    ctx.fillRect(-17, -17, 34, 34);
    ctx.strokeStyle = '#080c0c';
    ctx.lineWidth = 1.2;
    ctx.strokeRect(-17.5, -17.5, 35, 35);
    ctx.restore();
    ctx.fillStyle = '#080c0c';
    ctx.font = '700 8px Bahnschrift, "Segoe UI", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('HUB', 0, 0.5);
    ctx.restore();

    // node glyphs: small ink diamonds with solid square cores
    for (const n of nodePoints) {
      ctx.save();
      ctx.translate(n.px, n.py);
      ctx.rotate(Math.PI / 4);
      ctx.fillStyle = dark ? '#161e1c' : '#f7f8f2';
      ctx.fillRect(-10, -10, 20, 20);
      ctx.strokeStyle = dark ? '#edf4ee' : '#080c0c';
      ctx.lineWidth = 1.2;
      ctx.strokeRect(-10.5, -10.5, 21, 21);
      ctx.fillStyle = dark ? '#edf4ee' : '#080c0c';
      ctx.fillRect(-4.5, -4.5, 9, 9);
      ctx.fillStyle = n.cyan ? cyan : signal;
      ctx.fillRect(-2, -2, 4, 4);
      ctx.restore();
      if (!reduced) {
        const pulse = (t * 0.8 + n.phase) % 1;
        ctx.save();
        ctx.translate(n.px, n.py);
        ctx.rotate(Math.PI / 4 + pulse * 0.4);
        ctx.strokeStyle = ink(0.34 * (1 - pulse));
        ctx.lineWidth = 1;
        ctx.strokeRect(-14 - pulse * 10, -14 - pulse * 10, 28 + pulse * 20, 28 + pulse * 20);
        ctx.restore();
      }
      // labels
      const above = n.py < cy;
      const labelY = above ? Math.max(22, n.py - 27) : Math.min(h - 22, n.py + 22);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = '700 8px "Cascadia Code", Consolas, monospace';
      ctx.fillStyle = ink(0.85);
      ctx.fillText(n.label, n.px, labelY);
      ctx.font = '500 6.5px "Cascadia Code", Consolas, monospace';
      ctx.fillStyle = n.cyan ? 'rgba(10,135,141,0.95)' : ink(0.55);
      ctx.fillText(n.sub, n.px, labelY + (above ? -10 : 10));
    }

    // hairline corner marks
    ctx.strokeStyle = ink(0.38);
    ctx.lineWidth = 1;
    for (const [x, y, sx, sy] of [[w - 14, 34, -1, 1], [w - 14, h - 16, -1, -1], [14, 34, 1, 1], [14, h - 16, 1, -1]]) {
      ctx.beginPath();
      ctx.moveTo(x, y); ctx.lineTo(x + sx * 8, y);
      ctx.moveTo(x, y); ctx.lineTo(x, y + sy * 8);
      ctx.stroke();
    }
  }

  function fieldLoop(now) {
    if (!field.active) return;
    field.px += (field.tx - field.px) * 0.085;
    field.py += (field.ty - field.py) * 0.085;
    drawField(now);
    field.raf = requestAnimationFrame(fieldLoop);
  }

  function startField() {
    if (!field.canvas) return;
    const rect = field.canvas.getBoundingClientRect();
    if (rect.width < 10 || rect.height < 10) return;
    if (!field.ctx || Math.abs(field.w - rect.width) > 1 || Math.abs(field.h - rect.height) > 1) resizeField();
    if (field.active) return;
    if (state.reduced || state.view !== 'dashboard' || document.hidden) { drawField(performance.now()); return; }
    if (!field.startedAt) field.startedAt = performance.now();
    field.active = true;
    field.raf = requestAnimationFrame(fieldLoop);
  }

  function stopField() {
    field.active = false;
    if (field.raf) cancelAnimationFrame(field.raf);
    field.raf = 0;
  }

  function bindField() {
    const hero = field.hero;
    if (hero) {
      hero.addEventListener('pointermove', (event) => {
        if (state.reduced) return;
        const rect = hero.getBoundingClientRect();
        field.tx = clamp(((event.clientX - rect.left) / rect.width) * 2 - 1, -1, 1);
        field.ty = clamp(((event.clientY - rect.top) / rect.height) * 2 - 1, -1, 1);
      });
      hero.addEventListener('pointerleave', () => { field.tx = 0; field.ty = 0; });
    }
    if (field.canvas) {
      field.ro = new ResizeObserver(() => resizeField());
      field.ro.observe(field.canvas);
    }
    window.addEventListener('resize', () => { resizeAether(); bindLaneSliders(); });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) { stopField(); stopAether(); }
      else {
        startAether();
        if (state.view === 'dashboard') startField();
      }
    });
  }


hydrateStaticIcons();
initV5Extras();
bootApp();
