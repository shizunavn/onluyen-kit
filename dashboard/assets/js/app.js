/**
 * Dashboard shell: hash router, screen CSS injection, shared context, one global
 * run feed and the persistent dock. No document/window access at module top
 * level; boot() guards for Node imports.
 */
import { screens } from './screens/registry.js';
import * as apiModule from './api.js';
import { createRunFeed } from './stream.js';
import * as format from './format.js';
import * as components from './components/index.js';
import { h } from './components/dom.js';
import { toast } from './components/toast.js';

const DEFAULT_SCREEN = 'overview';

export async function startDashboardApp() {
  const doc = document;
  const win = doc.defaultView;
  if (!win) throw new Error('Không có cửa sổ trình duyệt để khởi động bảng điều khiển.');

  const view = doc.getElementById('view');
  const railNav = doc.getElementById('rail-nav');
  const railFoot = doc.getElementById('rail-foot');
  const statusStrip = doc.getElementById('status-strip');
  const dock = doc.getElementById('dock');
  const screenTitle = doc.getElementById('screen-title');
  if (!view) throw new Error('Thiếu phần tử #view trong index.html.');

  const dev = new URLSearchParams(win.location.search).get('dev') === '1';
  const loadedCss = new Set();

  let readApi = apiModule;
  let state = null;
  let config = null;
  let feed = null;
  let current = null;
  let currentId = null;
  let renderSeq = 0;
  let stopping = false;
  let dockKey = null;
  let pollTimer = null;

  if (dev) {
    const fixturesModule = await import('./fixtures/dev-fixtures.js');
    readApi = createDevApi(fixturesModule.fixtures);
  }

  buildRail();
  renderStatus();

  feed = createRunFeed({ api: readApi, onUpdate: () => renderDock() });

  win.addEventListener('hashchange', onHashChange);
  doc.addEventListener('keydown', onKeydown);

  try {
    state = await readApi.apiGet('/api/state');
    config = state?.config ?? null;
  } catch (error) {
    renderStatus();
    renderFatal(error);
    return { stop };
  }
  renderStatus();

  const initialId = routeId() || DEFAULT_SCREEN;
  try {
    win.history.replaceState(null, '', `#/${initialId}`);
  } catch {
    /* history can be unavailable in unusual embeddings; the router still works */
  }

  feed.refresh().catch((error) => {
    toast(`Không đọc được danh sách lượt chạy: ${errorMessage(error)}`, 'warn');
  });
  pollTimer = win.setInterval(() => {
    feed.refresh().catch(() => {});
  }, 20000);

  await renderScreen(initialId, { focus: false });

  return { stop };

  function buildRail() {
    if (!railNav) return;
    railNav.replaceChildren();
    for (const screen of screens) {
      railNav.append(
        h(
          'li',
          { class: 'olk-nav__item' },
          h(
            'a',
            {
              class: 'olk-nav__link',
              href: `#/${screen.id}`,
              'data-screen': screen.id,
            },
            h('span', { class: 'olk-nav__icon', 'aria-hidden': 'true', text: screen.icon || '•' }),
            h('span', { class: 'olk-nav__label', text: screen.title }),
          ),
        ),
      );
    }
    if (railFoot) {
      railFoot.replaceChildren(
        h('p', {
          class: 'olk-rail__hint',
          text: 'Alt+1…6 để chuyển màn hình. Tab để di chuyển, Enter để chọn.',
        }),
      );
    }
  }

  function renderStatus() {
    if (!statusStrip) return;
    statusStrip.replaceChildren();
    if (dev) {
      statusStrip.append(
        h('span', {
          class: 'olk-chip olk-chip--warn',
          title: 'Dữ liệu mẫu dùng cho phát triển giao diện, không phải trạng thái thật.',
          text: 'DỮ LIỆU GIẢ',
        }),
      );
    }
    if (!state) {
      statusStrip.append(chip('Đang kết nối máy chủ cục bộ…', 'warn'));
      return;
    }

    statusStrip.append(chip('Máy chủ cục bộ', 'ok'));
    if (state.node?.version) statusStrip.append(chip(`Node ${state.node.version}`, null, true));

    if (state.chrome) {
      const chromeReady = Boolean(state.chrome.path);
      statusStrip.append(chip(chromeReady ? 'Chrome đã nhận' : 'Chưa thấy Chrome', chromeReady ? 'ok' : 'warn'));
    }

    if (state.vault) {
      const vault = state.vault;
      statusStrip.append(
        chip(
          `Kho: ${format.fmtNumber(vault.enabledCount)}/${format.fmtNumber(vault.accountCount)} bật · ${vault.keyProtection || 'khóa'}`,
          vault.exists && vault.enabledCount > 0 ? 'ok' : 'warn',
        ),
      );
    }

    if (state.cache) {
      statusStrip.append(
        chip(
          `Cache: ${format.fmtNumber(state.cache.testCount)} đề · ${format.fmtNumber(state.cache.promptCount)} prompt`,
          null,
        ),
      );
    }

    if (state.links) {
      statusStrip.append(
        chip(`Liên kết: ${format.fmtNumber(state.links.count)}`, state.links.count > 0 ? null : 'warn'),
      );
    }

    if (state.counts) {
      statusStrip.append(chip(`Log: ${format.fmtNumber(state.counts.logs)}`, null));
    }

    if (state.active?.id) {
      statusStrip.append(chip(`Đang chạy #${state.active.id}`, 'ok'));
    }
  }

  function chip(text, tone, mono = false) {
    return h(
      'span',
      { class: 'olk-chip', title: String(text) },
      tone ? h('span', { class: `olk-chip__dot olk-chip__dot--${tone}`, 'aria-hidden': 'true' }) : null,
      h('span', { class: mono ? 'olk-mono' : null, text: String(text) }),
    );
  }

  function routeId() {
    const hash = win.location.hash || '';
    if (!hash.startsWith('#/')) return null;
    let id = hash.slice(2).split('?')[0];
    try {
      id = decodeURIComponent(id);
    } catch {
      /* keep the raw value and let the registry lookup reject it */
    }
    return screens.some((screen) => screen.id === id) ? id : null;
  }

  function onHashChange() {
    if (!(win.location.hash || '').startsWith('#/')) return;
    const id = routeId();
    if (!id) {
      try {
        win.history.replaceState(null, '', `#/${DEFAULT_SCREEN}`);
      } catch {
        /* ignore */
      }
      renderScreen(DEFAULT_SCREEN, { focus: true });
      return;
    }
    renderScreen(id, { focus: true });
  }

  function onKeydown(event) {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey) return;
    const target = event.target;
    const typing =
      target &&
      (target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'SELECT' ||
        target.isContentEditable);
    if (!event.altKey || typing) return;
    const index = Number(event.key);
    if (!Number.isInteger(index) || index < 1 || index > screens.length) return;
    event.preventDefault();
    go(screens[index - 1].id);
  }

  function go(id) {
    const target = screens.some((screen) => screen.id === id) ? id : DEFAULT_SCREEN;
    if (win.location.hash === `#/${target}`) {
      renderScreen(target, { focus: true });
      return;
    }
    win.location.hash = `#/${target}`;
  }

  function ensureCss(screen) {
    const href = new URL(dashboardRelative(screen.css), doc.baseURI).href;
    if (loadedCss.has(href)) return;
    const link = doc.createElement('link');
    link.rel = 'stylesheet';
    link.href = href;
    link.dataset.screen = screen.id;
    doc.head.append(link);
    loadedCss.add(href);
  }

  function setActiveNav(id) {
    if (!railNav) return;
    for (const link of railNav.querySelectorAll('a[data-screen]')) {
      if (link.dataset.screen === id) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
  }

  function updateChrome(screen) {
    if (screenTitle) screenTitle.textContent = screen.title;
    doc.title = `${screen.title} · OnluyenKit Dashboard`;
    setActiveNav(screen.id);
  }

  async function renderScreen(id, { focus = false, force = false } = {}) {
    const screen = screens.find((item) => item.id === id) || screens[0];
    if (!force && currentId === screen.id && current) {
      if (focus) view.focus({ preventScroll: true });
      return;
    }

    const seq = ++renderSeq;
    if (current && typeof current.unmount === 'function') {
      try {
        current.unmount();
      } catch (error) {
        report(error);
      }
    }
    current = null;
    currentId = null;

    updateChrome(screen);
    ensureCss(screen);
    view.replaceChildren(components.skeletonRows(3));
    view.setAttribute('aria-busy', 'true');

    let module;
    try {
      module = await import(new URL(dashboardRelative(screen.module), doc.baseURI).href);
    } catch (error) {
      if (seq !== renderSeq) return;
      renderScreenError(screen, error);
      return;
    }
    if (seq !== renderSeq) return;

    if (typeof module.mount !== 'function') {
      renderScreenError(screen, new Error(`Màn hình “${screen.id}” không export mount().`));
      return;
    }

    view.replaceChildren();
    let instance;
    try {
      instance = await module.mount(view, buildCtx());
    } catch (error) {
      if (seq !== renderSeq) return;
      renderScreenError(screen, error);
      return;
    }

    if (seq !== renderSeq) {
      if (instance && typeof instance.unmount === 'function') {
        try {
          instance.unmount();
        } catch (error) {
          report(error);
        }
      }
      return;
    }

    current = instance || {};
    currentId = screen.id;
    view.removeAttribute('aria-busy');
    renderDock();
    if (focus) view.focus({ preventScroll: true });
  }

  function renderScreenError(screen, error) {
    view.removeAttribute('aria-busy');
    view.replaceChildren(
      h(
        'div',
        { class: 'olk-card' },
        h('h2', { class: 'olk-header__title', text: 'Không mở được màn hình' }),
        h('p', { class: 'olk-error', text: errorMessage(error) }),
        h(
          'button',
          {
            type: 'button',
            class: 'olk-btn olk-btn--ghost',
            'on:click': () => renderScreen(screen.id, { force: true }),
          },
          'Thử lại',
        ),
      ),
    );
    toast(`Màn hình “${screen.title}” gặp lỗi: ${errorMessage(error)}`, 'danger');
  }

  function renderFatal(error) {
    view.removeAttribute('aria-busy');
    view.replaceChildren(
      h(
        'div',
        { class: 'olk-card' },
        h('h2', { class: 'olk-header__title', text: 'Không tải được bảng điều khiển' }),
        h('p', { class: 'olk-error', text: errorMessage(error) }),
        h(
          'button',
          {
            type: 'button',
            class: 'olk-btn olk-btn--primary',
            'on:click': () => bootData(),
          },
          'Thử lại',
        ),
      ),
    );
    if (statusStrip) statusStrip.replaceChildren(chip('Mất kết nối máy chủ cục bộ', 'danger'));
    toast(`Không kết nối được máy chủ: ${errorMessage(error)}`, 'danger');
  }

  async function bootData() {
    try {
      state = await readApi.apiGet('/api/state');
      config = state?.config ?? null;
      renderStatus();
      await renderScreen(routeId() || DEFAULT_SCREEN, { focus: false, force: true });
      feed.refresh().catch(() => {});
    } catch (error) {
      renderFatal(error);
    }
  }

  async function refreshAll() {
    try {
      state = await readApi.apiGet('/api/state');
      config = state?.config ?? null;
      renderStatus();
      await renderScreen(currentId || routeId() || DEFAULT_SCREEN, { force: true, focus: false });
    } catch (error) {
      toast(`Không tải lại được trạng thái: ${errorMessage(error)}`, 'danger');
      return state;
    }
    try {
      await feed.refresh();
    } catch (error) {
      toast(`Không tải lại được lượt chạy: ${errorMessage(error)}`, 'warn');
    }
    return state;
  }

  function buildCtx() {
    return {
      go,
      api: readApi,
      feed,
      format,
      components,
      toast,
      refresh: refreshAll,
      config,
      state,
    };
  }

  function dockSignature() {
    const run = feed.state.run;
    return JSON.stringify({
      id: run?.id ?? null,
      status: run?.status ?? null,
      counts: run?.counts ?? null,
      linkCount: run?.linkCount ?? null,
      currentId,
      stopping,
    });
  }

  function renderDock(force = false) {
    if (!dock) return;
    const signature = dockSignature();
    if (!force && signature === dockKey) return;
    dockKey = signature;
    dock.replaceChildren();

    const run = feed.state.run;
    if (!run || run.status !== 'running' || currentId === 'runs') return;

    const counts = run.counts || { ok: 0, skipped: 0, failed: 0 };
    const complete = (counts.ok || 0) + (counts.skipped || 0) + (counts.failed || 0);
    const linkCount = Number(run.linkCount) || complete;
    const running = run.status === 'running';
    const progress = components.createProgress({
      value: complete,
      max: linkCount,
      label: 'Tiến độ lượt chạy',
    });

    const meta = h(
      'div',
      { class: 'olk-dock__meta' },
      statusBadge(run),
      h('span', { class: 'olk-mono', text: `#${run.id}` }),
      h('span', { class: 'olk-chip', text: `Chế độ ${String(run.mode || 'api').toUpperCase()}` }),
      run.dryRun ? h('span', { class: 'olk-chip', text: 'Chạy thử' }) : null,
      run.submit ? h('span', { class: 'olk-chip olk-chip--danger', text: 'Nộp bài' }) : null,
    );

    const actions = h(
      'div',
      { class: 'olk-dock__actions' },
      h('a', { class: 'olk-btn olk-btn--ghost', href: '#/runs', text: 'Xem log' }),
      running
        ? h(
            'button',
            {
              type: 'button',
              class: 'olk-btn olk-btn--danger',
              disabled: stopping,
              'on:click': stopRun,
            },
            stopping ? 'Đang dừng…' : 'Dừng',
          )
        : null,
    );

    dock.append(h('div', { class: 'olk-dock__inner' }, meta, progress.el, actions));
  }

  function statusBadge(run) {
    const tone =
      run.status === 'done'
        ? 'ok'
        : run.status === 'failed'
          ? 'danger'
          : run.status === 'stopped'
            ? 'warn'
            : 'info';
    return h('span', {
      class: `olk-badge olk-badge--${tone}`,
      text: format.statusLabel(run),
    });
  }

  async function stopRun() {
    const run = feed.state.run;
    if (!run || stopping) return;
    stopping = true;
    renderDock(true);
    try {
      await readApi.apiPost(`/api/runs/${encodeURIComponent(run.id)}/stop`, {});
      toast('Đã gửi yêu cầu dừng lượt chạy.', 'warn');
      await feed.refresh();
    } catch (error) {
      toast(`Không dừng được lượt chạy: ${errorMessage(error)}`, 'danger');
    } finally {
      stopping = false;
      renderDock(true);
    }
  }

  function stop() {
    win.removeEventListener('hashchange', onHashChange);
    doc.removeEventListener('keydown', onKeydown);
    if (pollTimer) win.clearInterval(pollTimer);
    pollTimer = null;
    if (current && typeof current.unmount === 'function') {
      try {
        current.unmount();
      } catch (error) {
        report(error);
      }
    }
    current = null;
    currentId = null;
    feed.close();
  }
}

function createDevApi(fixtures) {
  const get = async (path) => {
    const key = String(path).split('?')[0];
    if (!Object.prototype.hasOwnProperty.call(fixtures, key)) {
      throw new apiModule.ApiError('NOT_FOUND', `Không có dữ liệu giả cho ${key}.`, 404);
    }
    return clone(fixtures[key]);
  };
  const write = async () => {
    throw new apiModule.ApiError(
      'DEV_READONLY',
      'Chế độ dữ liệu giả chỉ đọc — thao tác này không được gửi tới máy chủ.',
      403,
    );
  };
  return {
    ApiError: apiModule.ApiError,
    apiGet: get,
    apiPost: write,
    apiPut: write,
    apiPatch: write,
    apiDelete: write,
  };
}

function clone(value) {
  if (typeof structuredClone === 'function') return structuredClone(value);
  return JSON.parse(JSON.stringify(value));
}

function errorMessage(error) {
  if (error && typeof error.message === 'string' && error.message) return error.message;
  return 'Đã xảy ra lỗi không xác định.';
}

function dashboardRelative(path) {
  return String(path).replace(/^dashboard\//, '');
}

function report(error) {
  if (typeof console !== 'undefined' && typeof console.error === 'function') {
    console.error(error);
  }
}

function boot() {
  if (typeof document === 'undefined') return;
  if (!document.getElementById('view')) return;
  startDashboardApp().catch((error) => {
    const view = document.getElementById('view');
    if (view) {
      view.replaceChildren(
        h(
          'div',
          { class: 'olk-card' },
          h('h2', { class: 'olk-header__title', text: 'Không khởi động được bảng điều khiển' }),
          h('p', { class: 'olk-error', text: errorMessage(error) }),
        ),
      );
    }
  });
}

boot();
