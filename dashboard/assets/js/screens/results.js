/**
 * Results screen: one row per finished bulk run, a drawer with the per-test rows,
 * filters and CSV/JSON export. All data comes from /api/logs.
 */
import { downloadCsv, downloadJson } from '../export.js';

export const meta = { id: 'results', title: 'Kết quả', icon: '▤' };

const STATUS_FILTERS = [
  { value: 'all', label: 'Tất cả lượt chạy' },
  { value: 'clean', label: 'Không có bài lỗi' },
  { value: 'failed', label: 'Có bài lỗi' },
  { value: 'submitted', label: 'Đã nộp bài' },
  { value: 'grading', label: 'Đang chờ chấm' },
];

const DETAIL_COLUMNS = [
  { key: 'accountAlias', label: 'Tài khoản' },
  { key: 'testId', label: 'Bài' },
  { key: 'state', label: 'Trạng thái' },
  { key: 'progress', label: 'Tiến độ câu' },
  { key: 'score', label: 'Điểm', align: 'right' },
  { key: 'estimatedScore', label: 'Điểm dự kiến', align: 'right' },
  { key: 'difficulty', label: 'Độ khó' },
  { key: 'plannedSeconds', label: 'Mốc nộp (giây)', align: 'right' },
  { key: 'elapsedSeconds', label: 'Thời lượng (giây)', align: 'right' },
  { key: 'submitted', label: 'Nộp bài' },
  { key: 'model', label: 'Model' },
  { key: 'reason', label: 'Lý do' },
];

export function mount(root, ctx) {
  const { h, createTable, openDrawer, skeletonRows, emptyState, createBulletBar } = ctx.components;
  const { fmtDate, fmtTime, fmtNumber, fmtPercent, truncate } = ctx.format;
  const api = ctx.api;

  const box = h('div', { class: 'screen-results' });
  root.append(box);

  const note = h('p', { class: 'olk-hint screen-results__note', role: 'status', 'aria-live': 'polite' });
  const summaryHost = h('div', { class: 'olk-kpis screen-results__summary' });
  const tableHost = h('div', { class: 'olk-card screen-results__table' });

  const filters = { q: '', status: 'all', from: '', to: '' };
  let allLogs = [];
  let unmounted = false;
  let loading = false;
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
    const scored = Number(row?.scored) || 0;
    const average = row?.averageScore;
    const pending =
      row?.pendingScores != null ? Number(row.pendingScores) || 0 : Number(row?.gradingPending) || 0;
    if (scored > 0 && average != null && Number.isFinite(Number(average))) {
      const base = formatScore(average);
      return pending > 0 ? `${base} (${fmtNumber(pending)} chờ)` : base;
    }
    if (pending > 0 || row?.gradingPending) return 'Chờ chấm';
    return '—';
  }

  function hasPendingScores() {
    return Array.isArray(allLogs)
      && allLogs.some((row) => Number(row?.pendingScores) > 0 || Number(row?.gradingPending) > 0);
  }

  const search = h('input', {
    type: 'search',
    class: 'olk-input',
    id: 'results-search',
    placeholder: 'Tên tệp hoặc ngày…',
    autocomplete: 'off',
  });
  const status = h('select', { class: 'olk-select', id: 'results-status' }, [
    ...STATUS_FILTERS.map((item) => h('option', { value: item.value, text: item.label })),
  ]);
  const from = h('input', { type: 'date', class: 'olk-input', id: 'results-from' });
  const to = h('input', { type: 'date', class: 'olk-input', id: 'results-to' });

  const table = createTable({
    columns: [
      {
        key: 'createdAt',
        label: 'Thời gian',
        render: (row) =>
          h(
            'div',
            { class: 'screen-results__when' },
            h('span', { text: fmtDate(row.createdAt) }),
            h('span', { class: 'olk-muted olk-mono', text: fmtTime(row.createdAt) }),
          ),
      },
      {
        key: 'name',
        label: 'Tệp',
        render: (row) =>
          h('span', { class: 'olk-mono', title: row.name, text: truncate(row.name, 34) }),
      },
      { key: 'total', label: 'Tổng', align: 'right', render: (row) => fmtNumber(row.total) },
      { key: 'ok', label: 'Thành công', align: 'right', render: (row) => fmtNumber(row.ok) },
      { key: 'skipped', label: 'Bỏ qua', align: 'right', render: (row) => fmtNumber(row.skipped) },
      {
        key: 'failed',
        label: 'Lỗi',
        align: 'right',
        render: (row) =>
          h(
            'span',
            { class: row.failed > 0 ? 'olk-badge olk-badge--danger' : 'olk-badge olk-badge--ok' },
            fmtNumber(row.failed),
          ),
      },
      { key: 'submitted', label: 'Đã nộp', align: 'right', render: (row) => fmtNumber(row.submitted) },
      { key: 'partial', label: 'Một phần', align: 'right', render: (row) => fmtNumber(row.partial || 0) },
      {
        key: 'gradingPending',
        label: 'Chờ chấm',
        align: 'right',
        render: (row) => fmtNumber(row.gradingPending),
      },
      {
        key: 'averageScore',
        label: 'Điểm',
        align: 'right',
        render: (row) => logScoreLabel(row),
      },
    ],
    rows: [],
    rowKey: 'name',
    caption: 'Danh sách các lượt chạy đã ghi log',
    onRowClick: (row) => void openRun(row),
  });

  const toolbar = h(
    'div',
    { class: 'olk-card screen-results__toolbar' },
    h('h2', { class: 'olk-card__title', text: 'Lịch sử chạy' }),
    h(
      'div',
      { class: 'screen-results__filters' },
      h(
        'label',
        { class: 'olk-field', for: 'results-search' },
        h('span', { class: 'olk-field__label', text: 'Tìm' }),
        search,
      ),
      h(
        'label',
        { class: 'olk-field', for: 'results-status' },
        h('span', { class: 'olk-field__label', text: 'Lọc trạng thái' }),
        status,
      ),
      h(
        'label',
        { class: 'olk-field', for: 'results-from' },
        h('span', { class: 'olk-field__label', text: 'Từ ngày' }),
        from,
      ),
      h(
        'label',
        { class: 'olk-field', for: 'results-to' },
        h('span', { class: 'olk-field__label', text: 'Đến ngày' }),
        to,
      ),
    ),
    h(
      'div',
      { class: 'screen-results__actions' },
      h(
        'button',
        {
          type: 'button',
          class: 'olk-btn olk-btn--ghost',
          'on:click': () => {
            filters.q = '';
            filters.status = 'all';
            filters.from = '';
            filters.to = '';
            search.value = '';
            status.value = 'all';
            from.value = '';
            to.value = '';
            render();
          },
        },
        'Xóa bộ lọc',
      ),
      h(
        'button',
        {
          type: 'button',
          class: 'olk-btn',
          'on:click': () => exportFiltered(),
        },
        'Xuất CSV',
      ),
      h(
        'button',
        {
          type: 'button',
          class: 'olk-btn olk-btn--ghost',
          'on:click': () => refreshScores(),
        },
        'Cập nhật điểm',
      ),
      h(
        'button',
        {
          type: 'button',
          class: 'olk-btn olk-btn--ghost',
          'on:click': () => load(),
        },
        'Tải lại',
      ),
    ),
  );

  box.append(toolbar, summaryHost, note, tableHost);
  tableHost.append(skeletonRows(6));

  search.addEventListener('input', () => {
    filters.q = search.value.trim().toLowerCase();
    render();
  });
  status.addEventListener('change', () => {
    filters.status = status.value;
    render();
  });
  from.addEventListener('change', () => {
    filters.from = from.value;
    render();
  });
  to.addEventListener('change', () => {
    filters.to = to.value;
    render();
  });

  let unsubscribeFeed = () => {};
  if (ctx.feed && typeof ctx.feed.subscribe === 'function') {
    unsubscribeFeed = ctx.feed.subscribe((feedState) => {
      if (unmounted) return;
      const status = feedState?.status || 'idle';
      const runId = feedState?.run?.id || null;
      const runDone = status === 'done' && feedState?.run && feedState.run.status !== 'running';
      const changed = status !== feedStatus || runId !== feedRunId;
      feedStatus = status;
      feedRunId = runId;
      if (runDone && changed) load({ silent: allLogs.length > 0 });
    });
  }

  refreshTimer = setInterval(() => {
    if (unmounted || !hasPendingScores()) return;
    load({ silent: true });
  }, 4000);
  if (refreshTimer && typeof refreshTimer.unref === 'function') refreshTimer.unref();

  load();

  return { unmount };

  function unmount() {
    unmounted = true;
    unsubscribeFeed();
    if (refreshTimer) {
      clearInterval(refreshTimer);
      refreshTimer = null;
    }
  }

  async function load(options = {}) {
    if (loading) return;
    const silent = options.silent === true && allLogs.length > 0;
    loading = true;
    if (!silent) {
      note.textContent = 'Đang tải lịch sử chạy…';
      tableHost.replaceChildren(skeletonRows(6));
      summaryHost.replaceChildren();
    }
    try {
      const data = await api.apiGet('/api/logs');
      if (unmounted) return;
      allLogs = Array.isArray(data.logs) ? data.logs : [];
      render();
    } catch (error) {
      if (unmounted || silent) return;
      note.textContent = '';
      tableHost.replaceChildren(
        h(
          'div',
          { class: 'olk-error' },
          h('p', { class: 'olk-error__title', text: 'Không tải được lịch sử chạy' }),
          h('p', { class: 'olk-error__hint', text: error.message }),
          h(
            'button',
            { type: 'button', class: 'olk-btn olk-btn--primary', 'on:click': () => load() },
            'Thử lại',
          ),
        ),
      );
    } finally {
      loading = false;
    }
  }

  async function refreshScores() {
    try {
      await api.apiPost('/api/scores/refresh', {});
      ctx.toast('Đang cập nhật điểm từ Onluyen…', 'info');
      load({ silent: true });
    } catch (error) {
      ctx.toast(error?.message || 'Không thể cập nhật điểm.', 'danger');
    }
  }

  function filteredLogs() {
    const fromTime = filters.from ? new Date(`${filters.from}T00:00:00`).getTime() : null;
    const toTime = filters.to ? new Date(`${filters.to}T23:59:59.999`).getTime() : null;
    return allLogs.filter((row) => {
      if (filters.q) {
        const haystack = `${row.name} ${row.createdAt}`.toLowerCase();
        if (!haystack.includes(filters.q)) return false;
      }
      if (filters.status === 'clean' && Number(row.failed) > 0) return false;
      if (filters.status === 'failed' && !(Number(row.failed) > 0)) return false;
      if (filters.status === 'submitted' && !(Number(row.submitted) > 0)) return false;
      if (filters.status === 'grading' && !(Number(row.gradingPending) > 0 || Number(row.pendingScores) > 0)) return false;
      const time = new Date(row.createdAt).getTime();
      if (Number.isFinite(time)) {
        if (fromTime !== null && time < fromTime) return false;
        if (toTime !== null && time > toTime) return false;
      }
      return true;
    });
  }

  function totals(rows) {
    return rows.reduce(
      (acc, row) => {
        acc.total += Number(row.total) || 0;
        acc.ok += Number(row.ok) || 0;
        acc.skipped += Number(row.skipped) || 0;
        acc.failed += Number(row.failed) || 0;
        acc.submitted += Number(row.submitted) || 0;
        acc.gradingPending += Number(row.gradingPending) || 0;
        return acc;
      },
      { total: 0, ok: 0, skipped: 0, failed: 0, submitted: 0, gradingPending: 0 },
    );
  }

  function render() {
    const rows = filteredLogs();
    const sum = totals(rows);

    summaryHost.replaceChildren(
      createBulletBar({
        label: 'Bài thành công',
        value: sum.ok,
        max: sum.total,
        targetText: `${fmtNumber(sum.total)} bài`,
      }).el,
      createBulletBar({
        label: 'Bài lỗi',
        value: sum.failed,
        max: sum.total,
        targetText: `${fmtPercent(sum.failed, sum.total)} tổng số bài`,
      }).el,
      createBulletBar({
        label: 'Đã nộp',
        value: sum.submitted,
        max: sum.total,
        targetText: `${fmtNumber(sum.submitted)} lượt`,
      }).el,
      createBulletBar({
        label: 'Chờ chấm',
        value: sum.gradingPending,
        max: sum.total,
        targetText: `${fmtNumber(sum.gradingPending)} lượt`,
      }).el,
    );

    note.textContent =
      allLogs.length === 0
        ? ''
        : `${fmtNumber(rows.length)}/${fmtNumber(allLogs.length)} lượt chạy · ${fmtNumber(sum.total)} bài · ${fmtNumber(sum.skipped)} bỏ qua`;
    note.classList.toggle('olk-muted', true);

    tableHost.replaceChildren();
    if (allLogs.length === 0) {
      tableHost.append(
        emptyState({
          title: 'Chưa có lượt chạy nào',
          hint: 'Mỗi lượt chạy ghi một tệp trong logs/. Hãy chạy một lượt ở màn Hình chạy, rồi quay lại đây.',
          action: { label: 'Mở màn Hình chạy', onClick: () => ctx.go('runs') },
        }),
      );
      return;
    }
    if (rows.length === 0) {
      tableHost.append(
        emptyState({
          title: 'Không có lượt chạy nào khớp bộ lọc',
          hint: 'Xóa bộ lọc để xem toàn bộ lịch sử.',
          action: {
            label: 'Xóa bộ lọc',
            onClick: () => {
              filters.q = '';
              filters.status = 'all';
              filters.from = '';
              filters.to = '';
              search.value = '';
              status.value = 'all';
              from.value = '';
              to.value = '';
              render();
            },
          },
        }),
      );
      return;
    }
    table.update(rows);
    tableHost.append(table.el);
  }

  function exportFiltered() {
    const rows = filteredLogs();
    if (rows.length === 0) {
      ctx.toast('Không có dòng nào để xuất.', 'warn');
      return;
    }
    downloadCsv(
      `onluyen-runs-${stamp()}.csv`,
      [
        { key: 'name', label: 'Tệp' },
        { key: 'createdAt', label: 'Thời gian' },
        { key: 'total', label: 'Tổng' },
        { key: 'ok', label: 'Thành công' },
        { key: 'skipped', label: 'Bỏ qua' },
        { key: 'failed', label: 'Lỗi' },
        { key: 'submitted', label: 'Đã nộp' },
        { key: 'gradingPending', label: 'Chờ chấm' },
      ],
      rows,
    );
    ctx.toast(`Đã xuất ${rows.length} lượt chạy ra CSV.`, 'ok');
  }

  async function openRun(row) {
    const bodyHost = h('div', { class: 'screen-results__drawer-body' }, skeletonRows(5));
    const drawer = openDrawer({ title: row.name, body: bodyHost });
    let detail = null;
    let pollTimer = null;
    let pollBusy = false;

    function stopPolling() {
      if (!pollTimer) return;
      clearInterval(pollTimer);
      pollTimer = null;
    }

    function detailHasPending(data) {
      const rows = Array.isArray(data?.rows) ? data.rows : [];
      return rows.some(
        (item) =>
          item &&
          (item.gradingPending === true ||
            (item.score == null && item.submitted === true) ||
            (item.score == null && item.reason === 'account-cache')),
      );
    }

    function drawDetail() {
      if (!detail || !drawer.el.isConnected || unmounted) {
        stopPolling();
        return;
      }
      const items = Array.isArray(detail.rows) ? detail.rows : [];
      const sum = totals(items.map(toSummaryRow));
      const detailTable = createTable({
        columns: DETAIL_COLUMNS.map((col) => {
          if (col.key === 'state') {
            return {
              key: 'state',
              label: col.label,
              render: (item) => {
                const chip = rowState(item);
                return h(
                  'span',
                  { class: `olk-badge olk-badge--${chip.kind}` },
                  chip.label,
                  item.reason ? h('span', { class: 'olk-sr-only', text: `: ${item.reason}` }) : null,
                );
              },
            };
          }
          if (col.key === 'progress') {
            return {
              key: 'progress',
              label: col.label,
              render: (item) => {
                if (item.answered == null && !item.questions) return '—';
                const reasons = (item.failedQuestions || [])
                  .slice(0, 3)
                  .map(f => `Câu ${f.number}: ${f.reason || f.code || ''}`)
                  .join('; ');
                return h('span', {
                  title: reasons || undefined,
                  text: `${item.answered ?? '—'}/${item.questions || '—'} trả lời · ${item.blank ?? 0} trống · ${item.partiallyFilled ?? 0} điền dở · ${item.unknown ?? 0} chưa rõ · ${item.notReached ?? 0} chưa tới`,
                });
              },
            };
          }
          if (col.key === 'accountAlias') {
            return {
              key: col.key,
              label: col.label,
              render: (item) =>
                h('span', { title: String(item.accountAlias || ''), text: truncate(item.accountAlias || '—', 24) }),
            };
          }
          if (col.key === 'testId') {
            return {
              key: col.key,
              label: col.label,
              render: (item) => h('span', { class: 'olk-mono', title: String(item.url || ''), text: item.testId || '—' }),
            };
          }
          if (col.key === 'submitted') {
            return {
              key: col.key,
              label: col.label,
              render: (item) => (item.submitted ? 'Có' : '—'),
            };
          }
          if (col.key === 'score') {
            return {
              key: col.key,
              label: col.label,
              align: 'right',
              render: (item) =>
                item.score != null ? formatScore(item.score) : item.gradingPending ? 'Chờ chấm' : '—',
            };
          }
          if (col.key === 'estimatedScore') {
            return {
              key: col.key,
              label: col.label,
              align: 'right',
              render: (item) => {
                if (item.estimatedScore == null) return '—';
                const base = fmtNumber(item.estimatedScore, Number.isInteger(item.estimatedScore) ? 0 : 2);
                const min = item.estimatedScoreMin;
                const max = item.estimatedScoreMax;
                return min != null && max != null && (min !== item.estimatedScore || max !== item.estimatedScore)
                  ? `${base} (${fmtNumber(min, 2)}–${fmtNumber(max, 2)})`
                  : base;
              },
            };
          }
          if (col.key === 'difficulty') {
            return {
              key: col.key,
              label: col.label,
              render: (item) => {
                const d = item.difficulty;
                if (!d) return '—';
                const coverage = d.coverage == null ? '—' : `${Math.round(d.coverage * 100)}%`;
                const title = (d.reasons || []).join(' ');
                return h('span', {
                  class: d.degraded ? 'olk-muted' : undefined,
                  title: title || undefined,
                  text: `${coverage}${d.degraded ? ' · thiếu một phần' : ''}`,
                });
              },
            };
          }
          if (['plannedSeconds', 'elapsedSeconds'].includes(col.key)) {
            return {
              key: col.key,
              label: col.label,
              align: 'right',
              render: (item) => {
                const value = item[col.key];
                return value == null ? '—' : fmtNumber(value, Number.isInteger(value) ? 0 : 2);
              },
            };
          }
          if (col.key === 'reason') {
            return {
              key: col.key,
              label: col.label,
              render: (item) =>
                item.reason
                  ? h('span', { class: 'olk-muted', title: String(item.reason), text: truncate(item.reason, 42) })
                  : '—',
            };
          }
          return col;
        }),
        rows: items,
        rowKey: (item, index) => `${item.testId || 'x'}-${index}`,
        caption: `Chi tiết ${row.name}`,
        empty: 'Tệp log không có dòng kết quả nào.',
      });

      bodyHost.replaceChildren(
        h(
          'div',
          { class: 'olk-kpis screen-results__drawer-kpis' },
          createBulletBar({ label: 'Thành công', value: sum.ok, max: sum.total, targetText: `${sum.total} bài` }).el,
          createBulletBar({ label: 'Lỗi', value: sum.failed, max: sum.total, targetText: `${sum.failed} bài` }).el,
          createBulletBar({ label: 'Bỏ qua', value: sum.skipped, max: sum.total, targetText: `${sum.skipped} bài` }).el,
        ),
        h(
          'div',
          { class: 'screen-results__drawer-actions' },
          h(
            'button',
            {
              type: 'button',
              class: 'olk-btn',
              'on:click': () => {
                downloadCsv(`onluyen-${row.name.replace(/\.json$/, '')}.csv`, DETAIL_COLUMNS, items);
                ctx.toast('Đã xuất chi tiết ra CSV.', 'ok');
              },
            },
            'Xuất CSV',
          ),
          h(
            'button',
            {
              type: 'button',
              class: 'olk-btn olk-btn--ghost',
              'on:click': () => {
                downloadJson(`${row.name}`, detail);
                ctx.toast('Đã xuất JSON.', 'ok');
              },
            },
            'Xuất JSON',
          ),
        ),
        detailTable.el,
      );
      if (!detailHasPending(detail)) stopPolling();
    }

    function startPolling() {
      if (pollTimer || !detailHasPending(detail)) return;
      pollTimer = setInterval(async () => {
        if (unmounted || !drawer.el.isConnected) {
          stopPolling();
          return;
        }
        if (!detailHasPending(detail)) {
          stopPolling();
          return;
        }
        if (pollBusy) return;
        pollBusy = true;
        try {
          const next = await api.apiGet(`/api/logs/${encodeURIComponent(row.name)}`);
          if (unmounted || !drawer.el.isConnected) {
            stopPolling();
            return;
          }
          if (JSON.stringify(next) !== JSON.stringify(detail)) {
            detail = next;
            drawDetail();
          }
        } catch (_error) {
          // keep polling; a transient read error should not close the drawer
        } finally {
          pollBusy = false;
        }
      }, 4000);
      if (pollTimer && typeof pollTimer.unref === 'function') pollTimer.unref();
    }

    try {
      detail = await api.apiGet(`/api/logs/${encodeURIComponent(row.name)}`);
    } catch (error) {
      bodyHost.replaceChildren(
        h(
          'div',
          { class: 'olk-error' },
          h('p', { class: 'olk-error__title', text: 'Không đọc được tệp log' }),
          h('p', { class: 'olk-error__hint', text: error.message }),
          h(
            'button',
            { type: 'button', class: 'olk-btn olk-btn--primary', 'on:click': () => drawer.close() },
            'Đóng',
          ),
        ),
      );
      return;
    }
    if (!drawer.el.isConnected || unmounted) return;

    drawDetail();
    startPolling();
  }

  function toSummaryRow(item) {
    return { total: 1, ok: item.ok ? 1 : 0, skipped: item.skipped ? 1 : 0, failed: item.ok || item.skipped ? 0 : 1 };
  }
}

function rowState(item) {
  if (item.skipped) return { label: 'Bỏ qua', kind: 'warn' };
  if (!item.ok) return { label: 'Lỗi', kind: 'danger' };
  if (item.gradingPending) return { label: 'Chờ chấm', kind: 'warn' };
  if (item.partial) return { label: 'Một phần', kind: 'warn' };
  if (item.submitted) return { label: 'Đã nộp', kind: 'ok' };
  return { label: 'Xong', kind: 'ok' };
}

function stamp() {
  const now = new Date();
  const pad = (value) => String(value).padStart(2, '0');
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
}
