import { h } from '../components/dom.js';

export const meta = { id: 'overview', title: 'Tổng quan', icon: '◧' };

const WEEK_TARGET = 20;
const RUN_TARGET = 5;
const CACHE_TARGET = 10;

const PROTECTION_LABEL = {
  dpapi: 'DPAPI',
  scrypt: 'mật khẩu',
  keyfile: 'keyfile',
  none: 'không mã hoá',
};

function num(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function parseLogNameDate(name) {
  const match = /(\d{4})-(\d{2})-(\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z/.exec(String(name || ''));
  if (!match) return null;
  return `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6]}.${match[7]}Z`;
}

export function mount(root, ctx) {
  const components = ctx.components || {};
  const format = ctx.format || {};
  const api = ctx.api;
  const go = typeof ctx.go === 'function' ? ctx.go : () => {};
  const feed = ctx.feed || null;

  const fmtNumber = (value) =>
    typeof format.fmtNumber === 'function' ? format.fmtNumber(value) : String(num(value));
  const fmtDateTime = (value) =>
    typeof format.fmtDateTime === 'function' ? format.fmtDateTime(value) : value ? String(value) : '—';
  const fmtDate = (value) =>
    typeof format.fmtDate === 'function' ? format.fmtDate(value) : value ? String(value) : '—';
  const fmtTime = (value) =>
    typeof format.fmtTime === 'function' ? format.fmtTime(value) : value ? String(value) : '—';
  const truncate = (value, size = 80) =>
    typeof format.truncate === 'function' ? format.truncate(value, size) : String(value ?? '').slice(0, size);
  const testIdFromUrl = (value) =>
    typeof format.testIdFromUrl === 'function' ? format.testIdFromUrl(value) : '';

  const skeletonRows = (count) =>
    typeof components.skeletonRows === 'function'
      ? components.skeletonRows(count)
      : h('p', { class: 'olk-skeleton', text: 'Đang tải…' });
  const emptyState =
    typeof components.emptyState === 'function'
      ? components.emptyState
      : ({ title = 'Chưa có dữ liệu', hint = '' } = {}) =>
          h(
            'div',
            { class: 'olk-empty' },
            h('p', { class: 'olk-empty__title', text: title }),
            hint ? h('p', { class: 'olk-empty__hint', text: hint }) : null,
          );
  const createTable = typeof components.createTable === 'function' ? components.createTable : null;
  const openDrawer = typeof components.openDrawer === 'function' ? components.openDrawer : null;
  const sparkline = typeof components.sparkline === 'function' ? components.sparkline : null;

  let alive = true;
  let stateData = null;
  let stateError = null;
  let logsData = null;
  let logsError = null;
  let refreshTimer = null;
  let feedStatus = 'idle';
  let feedRunId = null;

  function formatScore(value) {
    if (value == null || value === '') return '—';
    const score = Number(value);
    if (!Number.isFinite(score)) return '—';
    return fmtNumber(score, Number.isInteger(score) ? 0 : 2);
  }

  function logScoreLabel(row) {
    const scored = num(row?.scored);
    const average = row?.averageScore;
    const pending = row?.pendingScores != null ? num(row.pendingScores) : num(row?.gradingPending);
    if (scored > 0 && average != null && Number.isFinite(Number(average))) {
      const base = formatScore(average);
      return pending > 0 ? `${base} (${fmtNumber(pending)} chờ)` : base;
    }
    if (pending > 0 || row?.gradingPending) return 'Chờ chấm';
    return '—';
  }

  const activeHost = h('div', { class: 'screen-overview__active-host' });
  const readinessHost = h('div', { class: 'screen-overview__ready-host' });
  const kpiHost = h('div', { class: 'screen-overview__kpis' });
  const sparkHost = h('div', { class: 'screen-overview__spark-host' });
  const recentHost = h('div', { class: 'screen-overview__recent-host' });
  const resumeHost = h('div', { class: 'screen-overview__resume-host' });

  const screen = h(
    'div',
    { class: 'screen-overview' },
    h(
      'div',
      { class: 'olk-header' },
      h('h1', { class: 'olk-header__title', text: 'Tổng quan' }),
      h('p', {
        class: 'olk-header__sub',
        text: 'Kiểm tra nhanh Node.js, Chrome, kho tài khoản, khoá Gemini và danh sách đề trước khi chạy.',
      }),
    ),
    activeHost,
    h(
      'section',
      { class: 'olk-card', 'aria-labelledby': 'ov-ready-title' },
      h(
        'div',
        { class: 'olk-card__head' },
        h('h2', { class: 'olk-card__title', id: 'ov-ready-title', text: 'Điều kiện chạy' }),
      ),
      h('div', { class: 'olk-card__body' }, readinessHost),
    ),
    h(
      'section',
      { class: 'olk-card', 'aria-labelledby': 'ov-kpi-title' },
      h(
        'div',
        { class: 'olk-card__head' },
        h('h2', { class: 'olk-card__title', id: 'ov-kpi-title', text: 'Số liệu chính' }),
      ),
      h('div', { class: 'olk-card__body' }, kpiHost),
    ),
    h(
      'section',
      { class: 'olk-card', 'aria-labelledby': 'ov-spark-title' },
      h(
        'div',
        { class: 'olk-card__head' },
        h('h2', { class: 'olk-card__title', id: 'ov-spark-title', text: 'Bài nộp 7 ngày gần nhất' }),
      ),
      h('div', { class: 'olk-card__body' }, sparkHost),
    ),
    h(
      'section',
      { class: 'olk-card', 'aria-labelledby': 'ov-recent-title' },
      h(
        'div',
        { class: 'olk-card__head' },
        h('h2', { class: 'olk-card__title', id: 'ov-recent-title', text: 'Lượt chạy gần đây' }),
        h('button', {
          type: 'button',
          class: 'olk-btn olk-btn--ghost',
          'on:click': () => go('runs'),
        }, 'Mở Lượt chạy'),
      ),
      h('div', { class: 'olk-card__body' }, recentHost),
    ),
    resumeHost,
  );

  root.append(screen);

  function chip(kind, label) {
    const modifier =
      kind === 'ok'
        ? ' olk-chip--ok'
        : kind === 'warn'
          ? ' olk-chip--warn'
          : kind === 'danger'
            ? ' olk-chip--danger'
            : '';
    return h(
      'span',
      { class: `olk-chip${modifier}` },
      h('span', { class: 'olk-chip__dot', 'aria-hidden': 'true' }),
      label,
    );
  }

  function errorCard(message, retry) {
    return h(
      'div',
      { class: 'olk-error', role: 'alert' },
      h('p', { class: 'olk-error__text', text: message || 'Đã xảy ra lỗi khi tải dữ liệu.' }),
      h(
        'button',
        { type: 'button', class: 'olk-btn olk-btn--ghost', 'on:click': retry },
        'Thử lại',
      ),
    );
  }

  function buildReadiness(state) {
    const items = [];
    const rawNode = state?.node;
    const nodeVersion =
      typeof rawNode === 'string' ? rawNode : rawNode?.version || rawNode?.current || '';
    const nodeMajor = num((String(nodeVersion).match(/(\d+)/) || [])[1]);
    items.push({
      id: 'node',
      label: 'Node.js',
      value: nodeVersion || 'Không xác định',
      kind: nodeMajor >= 22 ? 'ok' : nodeMajor >= 20 ? 'warn' : 'danger',
      state: nodeMajor >= 22 ? 'Đạt' : 'Thiếu',
      hint:
        nodeMajor >= 22
          ? 'Phiên bản đủ điều kiện cho CLI.'
          : 'Cần Node.js 22.12 trở lên. Cài bản mới rồi khởi động lại bảng điều khiển.',
      action: nodeMajor >= 22 ? null : { label: 'Xem cài đặt', screen: 'settings' },
    });

    const chromePath =
      typeof state?.chrome === 'string' ? state.chrome : state?.chrome?.path || '';
    items.push({
      id: 'chrome',
      label: 'Chrome',
      value: chromePath ? 'Đã tìm thấy' : 'Chưa tìm thấy',
      kind: chromePath ? 'ok' : 'danger',
      state: chromePath ? 'Đạt' : 'Thiếu',
      hint: chromePath
        ? truncate(chromePath, 72)
        : 'Cài Chrome/Edge hoặc đặt biến CHROME_PATH rồi tải lại trang.',
      action: chromePath ? null : { label: 'Xem cài đặt', screen: 'settings' },
    });

    const vault = state?.vault || {};
    const vaultExists = vault.exists === true;
    const accountCount = num(vault.accountCount);
    const enabledCount = num(vault.enabledCount);
    const protection = PROTECTION_LABEL[vault.keyProtection] || vault.keyProtection || '';
    items.push({
      id: 'vault',
      label: 'Kho tài khoản',
      value: vaultExists
        ? `${fmtNumber(accountCount)} tài khoản · ${fmtNumber(enabledCount)} đang bật${protection ? ` · ${protection}` : ''}`
        : 'Chưa có kho tài khoản',
      kind: vaultExists && accountCount > 0 ? (enabledCount > 0 ? 'ok' : 'warn') : 'danger',
      state: vaultExists && accountCount > 0 ? (enabledCount > 0 ? 'Đạt' : 'Cần bật') : 'Thiếu',
      hint: vaultExists
        ? enabledCount > 0
          ? 'Kho đọc được trên máy này.'
          : 'Có tài khoản nhưng tất cả đang tắt — bật ít nhất một tài khoản.'
        : 'Tạo kho và thêm tài khoản trước khi chạy.',
      action: vaultExists && enabledCount > 0 ? null : { label: 'Mở Tài khoản', screen: 'accounts' },
    });

    const keyCount = num(state?.config?.geminiKeyCount);
    items.push({
      id: 'gemini',
      label: 'Khoá Gemini',
      value: `${fmtNumber(keyCount)} khoá`,
      kind: keyCount > 0 ? 'ok' : 'warn',
      state: keyCount > 0 ? 'Đạt' : 'Tuỳ chọn',
      hint:
        keyCount > 0
          ? 'Sẵn sàng cho chế độ hỏi đáp.'
          : 'Chế độ api và prompt vẫn chạy được; thêm khoá nếu dùng chế độ ask.',
      action: keyCount > 0 ? null : { label: 'Mở Cài đặt', screen: 'settings' },
    });

  const linkCount = (() => {
    const raw = state?.links;
    if (raw == null) return 0;
    if (typeof raw === 'number') return num(raw);
    if (Array.isArray(raw.lines)) return raw.lines.length;
    if (Array.isArray(raw.tests)) return raw.tests.length;
    if (raw.count != null) return num(raw.count);
    if (typeof raw.text === 'string') {
      return raw.text.split(/\r?\n/).filter((line) => line.trim() && !line.trim().startsWith('#')).length;
    }
    return 0;
  })();
  items.push({
      id: 'links',
      label: 'Danh sách đề',
      value: `${fmtNumber(linkCount)} liên kết`,
      kind: linkCount > 0 ? 'ok' : 'danger',
      state: linkCount > 0 ? 'Đạt' : 'Thiếu',
      hint:
        linkCount > 0
          ? 'Danh sách sẵn sàng để chạy.'
          : 'Chưa có liên kết nào — dán danh sách đề vào màn Thử nghiệm.',
      action: linkCount > 0 ? null : { label: 'Mở Thử nghiệm', screen: 'tests' },
    });

    return items;
  }

  function renderReadiness() {
    if (stateError) {
      readinessHost.replaceChildren(
        errorCard(`Không tải được trạng thái: ${stateError.message || 'lỗi không rõ'}`, loadState),
      );
      return;
    }
    if (!stateData) {
      readinessHost.replaceChildren(skeletonRows(4));
      return;
    }
    const items = buildReadiness(stateData);
    readinessHost.replaceChildren(
      h(
        'ul',
        { class: 'screen-overview__ready-list' },
        items.map((item) =>
          h(
            'li',
            { class: 'screen-overview__ready-row' },
            h(
              'div',
              { class: 'screen-overview__ready-main' },
              h('span', { class: 'screen-overview__ready-label', text: item.label }),
              h('span', { class: 'screen-overview__ready-value', text: item.value }),
            ),
            chip(item.kind, item.state),
            h('p', { class: 'screen-overview__ready-hint', text: item.hint }),
            item.action
              ? h(
                  'button',
                  {
                    type: 'button',
                    class: 'olk-btn olk-btn--ghost screen-overview__ready-action',
                    'on:click': () => go(item.action.screen),
                  },
                  item.action.label,
                )
              : null,
          ),
        ),
      ),
    );
  }

  function bulletTrack(value, target, label) {
    const pct = target > 0 ? Math.max(0, Math.min(100, Math.round((value / target) * 100))) : 0;
    const fill = h('div', { class: 'olk-bullet__fill screen-overview__fill' });
    fill.style.setProperty('--fill', `${pct}%`);
    const track = h(
      'div',
      { class: 'olk-bullet__track', role: 'img', 'aria-label': `${label}: ${fmtNumber(value)} trên mục tiêu ${fmtNumber(target)}` },
      fill,
    );
    return track;
  }

  function renderKpis() {
    if (stateError || !stateData) {
      const placeholders = [
        ['Bài nộp · 7 ngày', WEEK_TARGET],
        ['Lượt chạy đã ghi', RUN_TARGET],
        ['Đề đã cache', CACHE_TARGET],
        ['Tài khoản đang bật', 1],
      ];
      kpiHost.replaceChildren(
        ...placeholders.map(([label, target]) =>
          h(
            'div',
            { class: 'olk-kpi screen-overview__kpi' },
            h('span', { class: 'olk-kpi__label', text: label }),
            h('span', { class: 'olk-kpi__value', text: '—' }),
            h('div', { class: 'olk-bullet__track' }),
            h('span', {
              class: 'screen-overview__kpi-target',
              text: `Mục tiêu ≥ ${fmtNumber(target)}`,
            }),
          ),
        ),
      );
      return;
    }

    const state = stateData;
    const days = Array.isArray(state?.counts?.submissions7d) ? state.counts.submissions7d : [];
    const weekTotal = days.reduce(
      (sum, day) => sum + num(typeof day === 'object' && day ? day.count : day),
      0,
    );
    const runCount = num(state?.counts?.logs);
    const cacheCount = num(state?.cache?.testCount);
    const enabledCount = num(state?.vault?.enabledCount);

    const kpis = [
      { label: 'Bài nộp · 7 ngày', value: weekTotal, target: WEEK_TARGET, targetText: `Mục tiêu ≥ ${fmtNumber(WEEK_TARGET)} bài/tuần` },
      { label: 'Lượt chạy đã ghi', value: runCount, target: RUN_TARGET, targetText: `Mục tiêu ≥ ${fmtNumber(RUN_TARGET)} lượt` },
      { label: 'Đề đã cache', value: cacheCount, target: CACHE_TARGET, targetText: `Mục tiêu ≥ ${fmtNumber(CACHE_TARGET)} đề` },
      { label: 'Tài khoản đang bật', value: enabledCount, target: 1, targetText: 'Cần ≥ 1 tài khoản để chạy' },
    ];

    kpiHost.replaceChildren(
      ...kpis.map((kpi) =>
        h(
          'div',
          { class: 'olk-kpi screen-overview__kpi' },
          h('span', { class: 'olk-kpi__label', text: kpi.label }),
          h('span', { class: 'olk-kpi__value', text: fmtNumber(kpi.value) }),
          bulletTrack(kpi.value, kpi.target, kpi.label),
          h('span', { class: 'screen-overview__kpi-target', text: kpi.targetText }),
          h('span', {
            class: 'screen-overview__kpi-ratio',
            text: `${fmtNumber(kpi.value)} / ${fmtNumber(kpi.target)}`,
          }),
        ),
      ),
    );
  }

  function buildBars(values, labels, max) {
    const cols = values.map((value, index) => {
      const bucket = max > 0 ? Math.max(0, Math.min(4, Math.ceil((value / max) * 4))) : 0;
      return h(
        'span',
        { class: 'screen-overview__bar-col', title: `${labels[index]}: ${fmtNumber(value)}` },
        h('span', { class: 'screen-overview__bar-spacer', 'aria-hidden': 'true' }),
        h('span', { class: `screen-overview__bar screen-overview__bar--${bucket}` }),
        h('span', { class: 'screen-overview__bar-label', text: labels[index] }),
      );
    });
    return h('div', { class: 'screen-overview__bars', 'aria-hidden': 'true' }, cols);
  }

  function renderSpark() {
    if (stateError) {
      sparkHost.replaceChildren(
        errorCard('Chưa có số liệu bài nộp vì không tải được trạng thái.', loadState),
      );
      return;
    }
    if (!stateData) {
      sparkHost.replaceChildren(skeletonRows(1));
      return;
    }

    const days = Array.isArray(stateData?.counts?.submissions7d) ? stateData.counts.submissions7d : [];
    if (days.length === 0) {
      sparkHost.replaceChildren(
        emptyState({
          title: 'Chưa có dữ liệu bài nộp',
          hint: 'Số liệu xuất hiện sau lượt chạy đầu tiên có nộp bài.',
          action: { label: 'Mở Lượt chạy', onClick: () => go('runs') },
        }),
      );
      return;
    }

    const values = days.map((day) => num(typeof day === 'object' && day ? day.count : day));
    const labels = days.map((day, index) =>
      day && typeof day === 'object' && day.date ? fmtDate(day.date) : `Ngày ${index + 1}`,
    );
    const total = values.reduce((sum, value) => sum + value, 0);
    const max = values.reduce((best, value) => Math.max(best, value), 0);
    const detailed = values.map((value, index) => `${labels[index]} ${fmtNumber(value)}`).join(', ');
    const ariaLabel = `Bài nộp 7 ngày gần nhất: tổng ${fmtNumber(total)}, cao nhất ${fmtNumber(max)}. Chi tiết: ${detailed}.`;

    let chart = null;
    if (sparkline) {
      try {
        const result = sparkline({ values, points: values, data: values, labels, ariaLabel });
        chart = result && result.el ? result.el : result;
      } catch (_error) {
        chart = null;
      }
    }
    if (!chart || typeof chart.nodeType !== 'number') {
      chart = buildBars(values, labels, max);
    }

    sparkHost.replaceChildren(
      chart,
      h('p', { class: 'screen-overview__spark-caption', text: ariaLabel }),
      h(
        'p',
        { class: 'screen-overview__note' },
        `Tổng ${fmtNumber(total)} bài trong 7 ngày · cao nhất ${fmtNumber(max)} bài/ngày.`,
      ),
    );
  }

  function renderActive() {
    activeHost.replaceChildren();
    const fromFeed =
      feed && feed.state && feed.state.run && feed.state.run.status === 'running'
        ? feed.state.run
        : null;
    const active = stateData?.active || fromFeed;
    if (!active) return;
    const run = typeof active === 'string' ? { id: active } : active;
    const counts = run.counts || {};
    const done = num(counts.ok) + num(counts.skipped) + num(counts.failed);
    const linkCount = num(run.linkCount) || done;

    activeHost.append(
      h(
        'section',
        { class: 'screen-overview__active', role: 'status', 'aria-live': 'polite' },
        h(
          'div',
          { class: 'screen-overview__active-text' },
          chip('ok', 'Đang chạy'),
          h('p', {
            class: 'screen-overview__active-title',
            text: `Lượt ${run.id || 'hiện tại'} · ${fmtNumber(done)}/${fmtNumber(linkCount)} bài`,
          }),
          h('p', {
            class: 'screen-overview__active-hint',
            text: 'Có lượt chạy đang mở. Theo dõi tiến độ và log trực tiếp ở màn Lượt chạy.',
          }),
        ),
        h(
          'button',
          {
            type: 'button',
            class: 'olk-btn olk-btn--primary',
            'on:click': () => go('runs'),
          },
          'Theo dõi',
        ),
      ),
    );
  }

  function openLogDetail(name) {
    if (!openDrawer) return;
    const body = h('div', { class: 'screen-overview__drawer' });
    openDrawer({ title: `Chi tiết ${name}`, body });
    const load = async () => {
      body.replaceChildren(skeletonRows(4));
      try {
        const result = await api.apiGet(`/api/logs/${encodeURIComponent(name)}`);
        if (!alive) return;
        renderLogBody(body, result);
      } catch (error) {
        if (!alive) return;
        body.replaceChildren(
          errorCard(`Không đọc được log: ${error.message || 'lỗi không rõ'}`, load),
        );
      }
    };
    load();
  }

  function renderLogBody(body, result) {
    const rows = Array.isArray(result?.rows) ? result.rows : [];
    if (rows.length === 0) {
      body.replaceChildren(
        emptyState({ title: 'Log trống', hint: 'File này không có dòng kết quả nào.' }),
      );
      return;
    }

    const columns = [
      {
        label: 'Tài khoản',
        render: (row) => row.accountAlias || row.account || row.alias || row.label || '—',
      },
      {
        label: 'Đề',
        render: (row) =>
          row.testId || testIdFromUrl(row.url) || truncate(row.url || '', 48) || '—',
      },
      {
        label: 'Kết quả',
        render: (row) =>
          row.ok ? 'Đạt' : row.skipped ? 'Bỏ qua' : row.failed ? 'Lỗi' : '—',
      },
      {
        label: 'Câu',
        align: 'right',
        render: (row) => row.questions ?? row.questionCount ?? row.total ?? '—',
      },
      {
        label: 'Điểm',
        align: 'right',
        render: (row) =>
          row.score != null ? formatScore(row.score) : row.gradingPending ? 'Chờ chấm' : '—',
      },
      {
        label: 'Ghi chú',
        render: (row) => truncate(row.reason || row.error || row.note || '', 90) || '—',
      },
    ];

    if (createTable) {
      const table = createTable({
        columns,
        rows,
        rowKey: (row) => String(row.testId || row.url || row.accountAlias || row.account || 'row'),
        caption: `Chi tiết ${result?.name || ''}`,
      });
      body.replaceChildren(
        h('p', { class: 'screen-overview__note', text: `${fmtNumber(rows.length)} dòng kết quả` }),
        table.el,
      );
      return;
    }

    body.replaceChildren(
      h(
        'ul',
        { class: 'screen-overview__drawer-list' },
        rows.map((row) =>
          h('li', {
            text: `${row.accountAlias || row.account || '—'} · ${row.testId || row.url || '—'} · ${
              row.ok ? 'Đạt' : row.skipped ? 'Bỏ qua' : 'Lỗi'
            }`,
          }),
        ),
      ),
    );
  }

  function renderRecent() {
    if (logsError) {
      recentHost.replaceChildren(
        errorCard(`Không tải được danh sách log: ${logsError.message || 'lỗi không rõ'}`, loadLogs),
      );
      return;
    }
    if (!logsData) {
      recentHost.replaceChildren(skeletonRows(4));
      return;
    }
    if (logsData.length === 0) {
      recentHost.replaceChildren(
        emptyState({
          title: 'Chưa có lượt chạy nào',
          hint: 'Chạy thử một lượt để bắt đầu ghi log và số liệu bài nộp.',
          action: { label: 'Mở Lượt chạy', onClick: () => go('runs') },
        }),
      );
      return;
    }

    const latest = logsData.slice(0, 5);
    const columns = [
      {
        label: 'Thời gian',
        render: (row) => fmtDateTime(row.createdAt || parseLogNameDate(row.name)),
      },
      { label: 'Số bài', align: 'right', render: (row) => fmtNumber(row.total) },
      { label: 'Thành công', align: 'right', render: (row) => fmtNumber(row.ok) },
      { label: 'Nộp bài', align: 'right', render: (row) => fmtNumber(row.submitted) },
      {
        label: 'Điểm',
        align: 'right',
        render: (row) => logScoreLabel(row),
      },
    ];

    const note =
      logsData.length > latest.length
        ? `Hiển thị 5 trong ${fmtNumber(logsData.length)} lượt chạy gần nhất. Mở một dòng để xem chi tiết.`
        : 'Chọn một dòng để xem chi tiết từng bài.';

    if (!createTable) {
      recentHost.replaceChildren(
        h(
          'ul',
          { class: 'screen-overview__drawer-list' },
          latest.map((row) =>
            h('li', null, h('button', {
              type: 'button',
              class: 'olk-btn olk-btn--ghost',
              'on:click': () => openLogDetail(row.name),
            }, `${row.name} · ${fmtNumber(row.ok)}/${fmtNumber(row.total)}`)),
          ),
        ),
      );
      return;
    }

    const table = createTable({
      columns,
      rows: latest,
      rowKey: 'name',
      caption: 'Năm lượt chạy gần nhất',
      empty: 'Chưa có lượt chạy nào.',
      onRowClick: (row) => openLogDetail(row.name),
    });

    recentHost.replaceChildren(table.el, h('p', { class: 'screen-overview__note', text: note }));
  }

  function renderResume() {
    if (logsError) {
      resumeHost.replaceChildren(
        h(
          'section',
          { class: 'olk-card screen-overview__resume-card' },
          h(
            'div',
            { class: 'olk-card__head' },
            h('h2', { class: 'olk-card__title', text: 'Tiếp tục lần chạy trước' }),
          ),
          h('div', { class: 'olk-card__body' }, errorCard('Không tải được lượt chạy gần nhất.', loadLogs)),
        ),
      );
      return;
    }
    const latest = logsData && logsData.length > 0 ? logsData[0] : null;
    const body = !logsData
      ? skeletonRows(1)
      : latest
      ? h(
          'div',
          { class: 'screen-overview__resume' },
          h('p', { class: 'screen-overview__resume-name', text: latest.name }),
          h('p', {
            class: 'screen-overview__resume-meta',
            text: `${fmtDateTime(latest.createdAt || parseLogNameDate(latest.name))} · ${fmtNumber(
              latest.total,
            )} bài · ${fmtNumber(latest.ok)} thành công · ${fmtNumber(latest.submitted)} nộp · ${fmtNumber(
              latest.failed,
            )} lỗi`,
          }),
          h(
            'button',
            {
              type: 'button',
              class: 'olk-btn olk-btn--primary',
              'on:click': () => go('runs'),
            },
            'Mở Lượt chạy',
          ),
        )
      : h(
          'p',
          { class: 'screen-overview__note' },
          'Chưa có lượt chạy nào để tiếp tục. Hãy tạo lượt chạy đầu tiên.',
        );

    resumeHost.replaceChildren(
      h(
        'section',
        { class: 'olk-card screen-overview__resume-card', 'aria-labelledby': 'ov-resume-title' },
        h(
          'div',
          { class: 'olk-card__head' },
          h('h2', { class: 'olk-card__title', id: 'ov-resume-title', text: 'Tiếp tục lần chạy trước' }),
        ),
        h('div', { class: 'olk-card__body' }, body),
      ),
    );
  }

  async function loadState() {
    stateError = null;
    renderReadiness();
    renderKpis();
    renderSpark();
    try {
      stateData = await api.apiGet('/api/state');
    } catch (error) {
      stateData = null;
      stateError = error;
    }
    if (!alive) return;
    renderReadiness();
    renderKpis();
    renderSpark();
    renderActive();
  }

  async function loadLogs(options = {}) {
    const silent = options.silent === true && logsData !== null;
    if (!silent) {
      logsError = null;
      renderRecent();
    }
    try {
      const result = await api.apiGet('/api/logs');
      logsData = Array.isArray(result?.logs) ? result.logs : [];
      logsError = null;
    } catch (error) {
      if (silent) return;
      logsData = null;
      logsError = error;
    }
    if (!alive) return;
    renderRecent();
    renderResume();
  }

  function hasPendingScores() {
    return Array.isArray(logsData)
      && logsData.some((row) => num(row?.pendingScores) > 0 || num(row?.gradingPending) > 0);
  }

  renderReadiness();
  renderKpis();
  renderSpark();
  renderRecent();
  renderResume();
  renderActive();

  let unsubscribe = () => {};
  if (feed && typeof feed.subscribe === 'function') {
    unsubscribe = feed.subscribe((feedState) => {
      if (!alive) return;
      renderActive();
      const status = feedState?.status || 'idle';
      const runId = feedState?.run?.id || null;
      const runDone = status === 'done' && feedState?.run && feedState.run.status !== 'running';
      const changed = status !== feedStatus || runId !== feedRunId;
      feedStatus = status;
      feedRunId = runId;
      if (runDone && changed) {
        loadLogs();
        loadState();
      }
    });
  }

  refreshTimer = setInterval(() => {
    if (!alive || !hasPendingScores()) return;
    loadLogs({ silent: true });
  }, 4000);
  if (refreshTimer && typeof refreshTimer.unref === 'function') refreshTimer.unref();

  loadState();
  loadLogs();

  return {
    unmount() {
      alive = false;
      unsubscribe();
      if (refreshTimer) {
        clearInterval(refreshTimer);
        refreshTimer = null;
      }
    },
  };
}
