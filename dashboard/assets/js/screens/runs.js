import { h } from '../components/dom.js';
import { createSubmissionTargets } from '../components/submission-targets.js';

export const meta = { id: 'runs', title: 'Lượt chạy', icon: '▤' };

const MODE_HINT = {
  api: 'Chế độ api: tự động giải các câu thiếu đáp án bằng Gemini API (dùng khoá trong Cài đặt).',
  prompt: 'Chế độ prompt: xuất prompt để bạn gửi ChatGPT/Claude/Gemini Web, rồi dán JSON đáp án ngay trên trang này.',
  ask: 'Chế độ ask: hỏi chọn chế độ trên CLI; khi chạy từ bảng điều khiển sẽ tự chuyển sang Gemini API.',
};

const REQUIRED_TEXT = 'NOP';

const STATUS_LABEL = {
  running: 'Đang chạy',
  done: 'Hoàn tất',
  failed: 'Thất bại',
  stopped: 'Đã dừng',
};

const TICK_LABEL = {
  cho: 'chờ',
  doing: 'đang làm',
  done: 'xong',
  skip: 'bỏ qua',
  err: 'lỗi',
};

const TICK_GLYPH = {
  cho: '·',
  doing: '▸',
  done: '✓',
  skip: '–',
  err: '×',
};

const CONSOLE_LIMIT = 500;

function num(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function accountId(account) {
  return String((account && (account.id ?? account.label ?? account.alias ?? account.username)) || '');
}

function accountLabel(account) {
  return String((account && (account.label || account.alias || account.id || account.username)) || '—');
}

function maskUsername(value) {
  const raw = String(value || '').trim();
  if (!raw) return '—';
  const at = raw.indexOf('@');
  if (at > 0) {
    const name = raw.slice(0, at);
    const head = name.slice(0, Math.min(2, name.length));
    return `${head}${'•'.repeat(Math.max(3, name.length - head.length))}${raw.slice(at)}`;
  }
  const head = raw.slice(0, Math.min(2, raw.length));
  return `${head}${'•'.repeat(Math.max(3, Math.max(0, raw.length - head.length)))}`;
}

function parseLinksText(text) {
  return String(text || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'));
}

function isErroneousLine(entry) {
  return entry.stream === 'err' || /LỖI|ERROR/i.test(entry.line || '');
}

function classifyTick(text, previous) {
  if (/SKIP/i.test(text)) return 'skip';
  if (/LỖI|ERROR/i.test(text)) return 'err';
  if (/nộp dự kiến|mốc nộp dự kiến/i.test(text)) return 'doing';
  if (/Hoàn tất|Nộp bài|Đã nộp/i.test(text)) return 'done';
  return previous === 'cho' ? 'doing' : previous;
}

export function mount(root, ctx) {
  const components = ctx.components || {};
  const format = ctx.format || {};
  const api = ctx.api;
  const go = typeof ctx.go === 'function' ? ctx.go : () => {};
  const toast = typeof ctx.toast === 'function' ? ctx.toast : () => {};
  const feed = ctx.feed || null;

  const fmtNumber = (value) =>
    typeof format.fmtNumber === 'function' ? format.fmtNumber(value) : String(num(value));
  const fmtDateTime = (value) =>
    typeof format.fmtDateTime === 'function' ? format.fmtDateTime(value) : value ? String(value) : '—';
  const fmtTime = (value) =>
    typeof format.fmtTime === 'function' ? format.fmtTime(value) : value ? String(value) : '';
  const truncate = (value, size = 80) =>
    typeof format.truncate === 'function' ? format.truncate(value, size) : String(value ?? '').slice(0, size);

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
  const confirmDialog =
    typeof components.confirmDialog === 'function' ? components.confirmDialog : null;

  let alive = true;
  let accounts = null;
  let accountsError = null;
  let accountsLoading = true;
  let selectionInitialised = false;
  let selected = new Set();
  let links = null;
  let linksError = null;
  let linksBusy = true;
  let starting = false;
  let filter = 'all';
  let autoScroll = true;

  const liveRaf =
    typeof requestAnimationFrame === 'function'
      ? requestAnimationFrame
      : (fn) => setTimeout(fn, 32);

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
      h('p', { class: 'olk-error__text', text: message || 'Đã xảy ra lỗi.' }),
      h(
        'button',
        { type: 'button', class: 'olk-btn olk-btn--ghost', 'on:click': retry },
        'Thử lại',
      ),
    );
  }

  const accountsHost = h('div', { class: 'screen-runs__accounts-host' });
  const accountsHint = h('p', { class: 'screen-runs__count-hint' });
  const linksHost = h('div', { class: 'screen-runs__links-host' });
  const formErrorEl = h('p', { class: 'screen-runs__form-error', role: 'alert' });
  formErrorEl.hidden = true;

  const modeSelect = h(
    'select',
    { class: 'olk-select', id: 'runs-mode' },
    ['api', 'prompt', 'ask'].map((mode) => h('option', { value: mode }, mode)),
  );
  modeSelect.value = (ctx.config && ctx.config.mode) || 'api';
  const modeHint = h('p', { class: 'screen-runs__field-hint', text: MODE_HINT[modeSelect.value] || '' });
  modeSelect.addEventListener('change', () => {
    modeHint.textContent = MODE_HINT[modeSelect.value] || '';
  });

  const concurrencySelect = h(
    'select',
    { class: 'olk-select', id: 'runs-concurrency' },
    [1, 2, 3, 4, 5, 6, 7, 8].map((n) =>
      h('option', { value: String(n) }, `${n} trình duyệt song song`),
    ),
  );
  concurrencySelect.value = String(Math.max(1, Math.min(8, num(ctx.config && ctx.config.concurrency, 2))));

  const prescanBox = h('input', { type: 'checkbox', id: 'runs-prescan' });
  prescanBox.checked = !(ctx.config && ctx.config.prescan === false);
  let targetsEdited = false;
  const submissionTargets = createSubmissionTargets(h, 'runs-targets', ctx.config?.submissionTargets, () => {
    targetsEdited = true;
  });

  const dryRunBox = h('input', { type: 'checkbox', id: 'runs-dryrun' });
  dryRunBox.checked = true;

  const submitBox = h('input', {
    type: 'checkbox',
    id: 'runs-submit',
    disabled: true,
    'aria-describedby': 'runs-nop-hint',
  });
  submitBox.checked = false;

  const nopInput = h('input', {
    type: 'text',
    id: 'runs-nop',
    class: 'olk-input screen-runs__nop-input',
    autocomplete: 'off',
    spellcheck: 'false',
    placeholder: 'NOP',
    'aria-describedby': 'runs-nop-hint runs-nop-error',
  });
  const nopError = h('p', { class: 'screen-runs__field-error', id: 'runs-nop-error', role: 'alert' });
  nopError.hidden = true;

  const startButton = h(
    'button',
    { type: 'button', class: 'olk-btn olk-btn--primary screen-runs__start', disabled: true },
    'Bắt đầu chạy',
  );
  startButton.disabled = true;

  nopInput.addEventListener('input', () => {
    const typed = nopInput.value.trim();
    const unlocked = typed === REQUIRED_TEXT;
    if (unlocked) {
      submitBox.disabled = false;
      nopError.hidden = true;
      nopError.textContent = '';
    } else {
      submitBox.checked = false;
      submitBox.disabled = true;
      if (typed) {
        nopError.textContent = `Phải gõ đúng chữ ${REQUIRED_TEXT} (in hoa) để mở khoá nộp bài.`;
        nopError.hidden = false;
      } else {
        nopError.hidden = true;
        nopError.textContent = '';
      }
    }
  });

  submitBox.addEventListener('change', () => {
    if (submitBox.checked) dryRunBox.checked = false;
  });
  dryRunBox.addEventListener('change', () => {
    if (dryRunBox.checked) submitBox.checked = false;
  });

  function setFormError(message) {
    if (message) {
      formErrorEl.textContent = message;
      formErrorEl.hidden = false;
    } else {
      formErrorEl.textContent = '';
      formErrorEl.hidden = true;
    }
  }

  function syncStart() {
    const blocked =
      starting ||
      accountsLoading ||
      Boolean(accountsError) ||
      linksBusy ||
      Boolean(linksError) ||
      !links ||
      links.count === 0;
    startButton.disabled = blocked;
  }

  function lastLoginText(account) {
    if (account.lastLoginOk === true) {
      return `Đăng nhập gần nhất: OK${account.lastLoginAt ? ` · ${fmtDateTime(account.lastLoginAt)}` : ''}`;
    }
    if (account.lastLoginOk === false) {
      return `Lỗi đăng nhập${account.lastError ? `: ${truncate(account.lastError, 60)}` : ''}`;
    }
    return 'Chưa có lần đăng nhập nào được ghi';
  }

  function renderAccounts() {
    accountsHint.textContent = accounts && accounts.length
      ? `${fmtNumber(selected.size)} đã chọn trên ${fmtNumber(accounts.length)} tài khoản`
      : '';
    if (accountsLoading) {
      accountsHost.replaceChildren(skeletonRows(2));
      return;
    }
    if (accountsError) {
      accountsHost.replaceChildren(
        errorCard(
          `Không đọc được kho tài khoản: ${accountsError.message || 'lỗi không rõ'}`,
          loadAccounts,
        ),
      );
      return;
    }
    if (!accounts || accounts.length === 0) {
      accountsHost.replaceChildren(
        emptyState({
          title: 'Kho chưa có tài khoản',
          hint: 'Thêm tài khoản vào kho trước khi chạy.',
          action: { label: 'Mở Tài khoản', onClick: () => go('accounts') },
        }),
      );
      return;
    }
    accountsHost.replaceChildren(
      h(
        'div',
        { class: 'screen-runs__accounts' },
        accounts.map((account) => {
          const enabled = account.enabled !== false;
          const id = accountId(account);
          return h(
            'label',
            { class: `screen-runs__account${enabled ? '' : ' screen-runs__account--off'}` },
            h('input', {
              type: 'checkbox',
              checked: selected.has(id),
              disabled: !enabled,
              'on:change': (event) => {
                if (event.target.checked) selected.add(id);
                else selected.delete(id);
                renderAccounts();
                setFormError('');
              },
            }),
            h(
              'span',
              { class: 'screen-runs__account-main' },
              h('span', { class: 'screen-runs__account-alias', text: accountLabel(account) }),
              h('span', { class: 'screen-runs__account-user', text: maskUsername(account.username) }),
            ),
            enabled ? chip('ok', 'Bật') : chip('warn', 'Tắt'),
            h('span', { class: 'screen-runs__account-login', text: lastLoginText(account) }),
          );
        }),
      ),
      h(
        'div',
        { class: 'olk-toolbar' },
        h(
          'button',
          {
            type: 'button',
            class: 'olk-btn olk-btn--ghost',
            'on:click': () => {
              selected = new Set(
                accounts.filter((a) => a.enabled !== false).map(accountId).filter(Boolean),
              );
              renderAccounts();
            },
          },
          'Chọn tất cả đang bật',
        ),
        h(
          'button',
          {
            type: 'button',
            class: 'olk-btn olk-btn--ghost',
            'on:click': () => {
              selected = new Set();
              renderAccounts();
            },
          },
          'Bỏ chọn hết',
        ),
      ),
    );
  }

  function renderLinks() {
    if (linksBusy) {
      linksHost.replaceChildren(skeletonRows(2));
      return;
    }
    if (linksError) {
      linksHost.replaceChildren(
        errorCard(`Không đọc được danh sách liên kết: ${linksError.message || 'lỗi không rõ'}`, loadLinks),
      );
      return;
    }
    if (!links || links.count === 0) {
      linksHost.replaceChildren(
        emptyState({
          title: 'Danh sách liên kết đang trống',
          hint: 'Dán URL các đề cần chạy vào màn Thử nghiệm trước khi bắt đầu.',
          action: { label: 'Sửa danh sách', onClick: () => go('tests') },
        }),
      );
      return;
    }
    const preview = links.lines.slice(0, 3);
    const more = links.count - preview.length;
    linksHost.replaceChildren(
      h(
        'div',
        { class: 'screen-runs__links' },
        h('p', {
          class: 'screen-runs__links-count',
          text: `${fmtNumber(links.count)} liên kết sẽ chạy theo thứ tự trong file.`,
        }),
        h(
          'ul',
          { class: 'screen-runs__links-preview' },
          preview.map((line) => h('li', { text: truncate(line, 90) })),
          more > 0 ? h('li', { class: 'screen-runs__links-more', text: `… và ${fmtNumber(more)} dòng nữa` }) : null,
        ),
        h('p', { class: 'screen-runs__field-hint', text: `Nguồn: ${links.file || 'bulk-tests.txt'}` }),
        h(
          'button',
          {
            type: 'button',
            class: 'olk-btn olk-btn--ghost',
            'on:click': () => go('tests'),
          },
          'Sửa danh sách',
        ),
      ),
    );
  }

  async function loadAccounts() {
    accountsLoading = true;
    accountsError = null;
    renderAccounts();
    syncStart();
    try {
      const result = await api.apiGet('/api/accounts');
      accounts = Array.isArray(result?.accounts) ? result.accounts : [];
      if (!selectionInitialised) {
        selected = new Set(
          accounts.filter((a) => a.enabled !== false).map(accountId).filter(Boolean),
        );
        selectionInitialised = true;
      }
    } catch (error) {
      accounts = null;
      accountsError = error;
    }
    accountsLoading = false;
    if (!alive) return;
    renderAccounts();
    syncStart();
  }

  async function loadLinks() {
    linksBusy = true;
    linksError = null;
    renderLinks();
    syncStart();
    try {
      const result = await api.apiGet('/api/links');
      const lines = parseLinksText(result?.text);
      const count = lines.length || num(result?.count, 0);
      links = { file: result?.file || '', count, lines };
    } catch (error) {
      links = null;
      linksError = error;
    }
    linksBusy = false;
    if (!alive) return;
    renderLinks();
    syncStart();
  }

  const statusHost = h('div', { class: 'screen-runs__status' });
  const lanesHost = h('div', { class: 'screen-runs__lanes' });
  const promptHost = h('div', { class: 'screen-runs__prompt-host' });
  const summaryHost = h('div', { class: 'screen-runs__summary-host' });
  let renderedPromptKey = '';
  let sendingPromptInput = false;
  let promptDraft = '';
  let cachedPromptImages = [];

  const consoleEl = h('div', {
    class: 'screen-runs__console',
    role: 'log',
    'aria-live': 'polite',
    tabindex: '0',
  });
  const consoleNote = h('p', { class: 'screen-runs__console-note' });

  const autoScrollBox = h('input', { type: 'checkbox', id: 'runs-autoscroll' });
  autoScrollBox.checked = true;
  autoScrollBox.addEventListener('change', () => {
    autoScroll = autoScrollBox.checked;
    if (autoScroll) consoleEl.scrollTop = consoleEl.scrollHeight;
  });

  consoleEl.addEventListener('scroll', () => {
    const atBottom =
      consoleEl.scrollTop + consoleEl.clientHeight >= consoleEl.scrollHeight - 12;
    if (atBottom && !autoScroll) {
      autoScroll = true;
      autoScrollBox.checked = true;
    } else if (!atBottom && autoScroll) {
      autoScroll = false;
      autoScrollBox.checked = false;
    }
  });

  function filterButtons() {
    return h(
      'div',
      { class: 'olk-toolbar screen-runs__seg', role: 'group', 'aria-label': 'Lọc log' },
      h(
        'button',
        {
          type: 'button',
          class: 'olk-btn olk-btn--ghost',
          'aria-pressed': filter === 'all' ? 'true' : 'false',
          'on:click': () => {
            filter = 'all';
            renderConsole();
          },
        },
        'Tất cả',
      ),
      h(
        'button',
        {
          type: 'button',
          class: 'olk-btn olk-btn--ghost',
          'aria-pressed': filter === 'error' ? 'true' : 'false',
          'on:click': () => {
            filter = 'error';
            renderConsole();
          },
        },
        'Lỗi',
      ),
    );
  }

  const copyButton = h('button', { type: 'button', class: 'olk-btn olk-btn--ghost' }, 'Sao chép log');
  copyButton.addEventListener('click', async () => {
    const lines = visibleLines()
      .map((entry) => `${entry.ts ? `[${fmtTime(entry.ts)}] ` : ''}${entry.line}`)
      .join('\n');
    if (!lines) {
      toast('Chưa có dòng log nào để sao chép.', 'warn');
      return;
    }
    try {
      await navigator.clipboard.writeText(lines);
      toast('Đã sao chép các dòng log đang hiển thị.', 'ok');
    } catch (_error) {
      toast('Không sao chép được — trình duyệt chặn clipboard.', 'danger');
    }
  });

  const consoleCard = h(
    'section',
    { class: 'olk-card screen-runs__console-card', 'aria-labelledby': 'runs-console-title' },
    h(
      'div',
      { class: 'olk-card__head' },
      h('h2', { class: 'olk-card__title', id: 'runs-console-title', text: 'Log trực tiếp' }),
      h(
        'div',
        { class: 'olk-toolbar' },
        filterButtons(),
        h(
          'label',
          { class: 'screen-runs__toggle' },
          autoScrollBox,
          h('span', { text: 'tự cuộn' }),
        ),
        copyButton,
      ),
    ),
    h('div', { class: 'olk-card__body' }, consoleEl, consoleNote),
  );

  const stopButton = h('button', { type: 'button', class: 'olk-btn olk-btn--danger' }, 'Dừng lượt chạy');
  stopButton.addEventListener('click', () => {
    stopRun();
  });

  async function stopRun() {
    const run = feed && feed.state ? feed.state.run : null;
    if (!run || run.status !== 'running') return;
    let confirmed = true;
    if (confirmDialog) {
      confirmed = await confirmDialog({
        title: 'Dừng lượt chạy?',
        message: 'Lượt chạy đang mở sẽ bị dừng giữa chừng. Kết quả từng bài đã xong vẫn được ghi lại.',
        confirmLabel: 'Dừng',
        cancelLabel: 'Chạy tiếp',
        danger: true,
      });
      confirmed = confirmed === true;
    }
    if (!confirmed || !alive) return;
    stopButton.disabled = true;
    try {
      await api.apiPost(`/api/runs/${encodeURIComponent(run.id)}/stop`, {});
      toast('Đã gửi yêu cầu dừng lượt chạy.', 'warn');
    } catch (error) {
      toast(`Không dừng được lượt chạy: ${error.message || 'lỗi không rõ'}`, 'danger');
    } finally {
      stopButton.disabled = false;
    }
  }

  function accountIndex() {
    const list = Array.isArray(accounts) ? accounts : [];
    return list.map((account) => ({
      id: accountId(account),
      label: accountLabel(account),
      aliases: [account.id, account.label, account.alias, account.username]
        .filter(Boolean)
        .map((value) => String(value).toLowerCase()),
    }));
  }

  function deriveLanes(run) {
    const registry = accountIndex();
    const ids = Array.isArray(run.accounts) && run.accounts.length ? run.accounts : [];
    const defs = ids.length
      ? ids.map((id) => {
          const known = registry.find(
            (entry) => entry.id === String(id) || entry.label === String(id),
          );
          return {
            label: known ? known.label : String(id),
            aliases: new Set(
              (known ? known.aliases : [String(id)]).concat([String(id).toLowerCase()]),
            ),
            ticks: Array(Math.max(0, num(run.linkCount))).fill('cho'),
            current: '',
            currentIndex: 0,
          };
        })
      : [
          {
            label: 'Tất cả tài khoản',
            aliases: new Set(),
            ticks: Array(Math.max(0, num(run.linkCount))).fill('cho'),
            current: '',
            currentIndex: 0,
          },
        ];

    const findLane = (rawLabel) => {
      const key = String(rawLabel || '').trim().toLowerCase();
      if (!key) return null;
      return defs.find((lane) => lane.aliases.has(key)) || null;
    };

    let currentLane = defs.length === 1 ? defs[0] : null;
    const lines = feed && feed.state ? feed.state.lines : [];
    for (const entry of lines) {
      const line = String(entry.line || '');
      const header = /^===\s*Tài khoản\s*\[\d+\/\d+\]\s*:\s*(.+?)\s*(?:\([^)]*\))?\s*===\s*$/.exec(line);
      if (header) {
        currentLane = findLane(header[1]);
        continue;
      }
      let lane = null;
      let index = 0;
      let rest = line;
      let match = /^\[([^\]]+)\]\s*\[(\d+)\/(\d+)\]\s*(.*)$/.exec(line);
      if (match) {
        lane = findLane(match[1]);
        index = num(match[2]);
        rest = match[4];
      } else {
        match = /^\[\s*(\d+)\/(\d+)\]\s*(.*)$/.exec(line);
        if (match) {
          lane = currentLane;
          index = num(match[1]);
          rest = match[3];
        }
      }
      if (!lane) continue;
      if (index >= 1 && index <= lane.ticks.length) {
        lane.currentIndex = index;
        lane.current = rest;
        lane.ticks[index - 1] = classifyTick(rest, lane.ticks[index - 1]);
      } else if (/Hoàn tất/i.test(rest)) {
        lane.ticks = lane.ticks.map((tickState) => (tickState === 'doing' ? 'done' : tickState));
      }
    }
    return defs;
  }

  function renderLanes(run) {
    const lanes = deriveLanes(run);
    if (!lanes.length) {
      lanesHost.replaceChildren(
        emptyState({ title: 'Lượt chạy không có tài khoản nào', hint: 'Kiểm tra lại lượt chạy hiện tại.' }),
      );
      return;
    }

    const legend = h(
      'div',
      { class: 'olk-toolbar screen-runs__legend' },
      Object.keys(TICK_LABEL).map((key) =>
        h(
          'span',
          { class: 'screen-runs__legend-item' },
          h('span', { class: `screen-runs__tick screen-runs__tick--${key}`, 'aria-hidden': 'true' }, TICK_GLYPH[key]),
          TICK_LABEL[key],
        ),
      ),
    );

    const laneEls = lanes.map((lane) => {
      const done = lane.ticks.filter((t) => t === 'done').length;
      const failed = lane.ticks.filter((t) => t === 'err').length;
      const skipped = lane.ticks.filter((t) => t === 'skip').length;
      const summary = `${fmtNumber(done)}/${fmtNumber(lane.ticks.length)} xong · ${fmtNumber(failed)} lỗi · ${fmtNumber(skipped)} bỏ qua`;
      return h(
        'div',
        { class: 'screen-runs__lane' },
        h(
          'div',
          { class: 'screen-runs__lane-head' },
          h('span', { class: 'screen-runs__lane-name', text: lane.label }),
          h('span', { class: 'screen-runs__lane-count', text: summary }),
        ),
        lane.ticks.length
          ? h(
              'div',
              {
                class: 'screen-runs__ticks',
                role: 'group',
                'aria-label': `${lane.label}: ${summary}`,
              },
              lane.ticks.map((tickState, index) =>
                h('span', {
                  class: `screen-runs__tick screen-runs__tick--${tickState}`,
                  title: `Bài ${index + 1}: ${TICK_LABEL[tickState]}`,
                  'aria-hidden': 'true',
                }, TICK_GLYPH[tickState]),
              ),
            )
          : h('p', { class: 'screen-runs__lane-current', text: 'Không rõ số liên kết của lượt chạy này.' }),
        h('p', {
          class: 'screen-runs__lane-current',
          text: lane.current ? `Hiện tại: ${truncate(lane.current, 100)}` : 'Chưa có dòng log nào cho tài khoản này.',
        }),
      );
    });

    lanesHost.replaceChildren(legend, ...laneEls);
  }

  function renderStatus(run) {
    statusHost.replaceChildren(
      h(
        'div',
        { class: 'screen-runs__status-row' },
        chip(
          run.status === 'running' ? 'ok' : run.status === 'failed' ? 'danger' : 'warn',
          STATUS_LABEL[run.status] || run.status || '—',
        ),
        run.dryRun ? chip('info', 'Chạy thử') : null,
        run.submit ? chip('danger', 'Nộp bài thật') : null,
        h('span', {
          class: 'screen-runs__status-meta',
          text: `Lượt ${run.id || '—'} · chế độ ${run.mode || '—'} · ${fmtNumber(run.linkCount)} liên kết`,
        }),
        run.status === 'running' ? stopButton : null,
      ),
    );
  }

  function renderSummary(run) {
    if (!run || run.status === 'running') {
      summaryHost.replaceChildren();
      return;
    }
    const counts = run.counts || {};
    const exportButton = h(
      'button',
      { type: 'button', class: 'olk-btn olk-btn--ghost' },
      'Xuất JSON',
    );
    exportButton.addEventListener('click', () => exportRunJson(run));

    summaryHost.replaceChildren(
      h(
        'section',
        { class: 'olk-card screen-runs__summary', 'aria-labelledby': 'runs-summary-title' },
        h(
          'div',
          { class: 'olk-card__head' },
          h('h2', { class: 'olk-card__title', id: 'runs-summary-title', text: 'Kết quả lượt chạy' }),
        ),
        h(
          'div',
          { class: 'olk-card__body' },
          h(
            'dl',
            { class: 'screen-runs__summary-list' },
            h('dt', { text: 'Trạng thái' }),
            h('dd', { text: STATUS_LABEL[run.status] || run.status || '—' }),
            h('dt', { text: 'Mã kết thúc' }),
            h('dd', { text: run.exitCode == null ? '—' : String(run.exitCode) }),
            h('dt', { text: 'Bài' }),
            h('dd', {
              text: `${fmtNumber(counts.ok)} thành công · ${fmtNumber(counts.skipped)} bỏ qua · ${fmtNumber(counts.failed)} lỗi`,
            }),
            h('dt', { text: 'File log' }),
            h('dd', { text: run.logName || '—' }),
          ),
          h(
            'div',
            { class: 'olk-toolbar' },
            exportButton,
            h(
              'button',
              {
                type: 'button',
                class: 'olk-btn olk-btn--primary',
                'on:click': () => go('results'),
              },
              'Mở kết quả',
            ),
          ),
        ),
      ),
    );
  }

  function exportRunJson(run) {
    const payload = {
      run,
      lines: (feed && feed.state ? feed.state.lines : []).map((entry) => ({
        ts: entry.ts,
        stream: entry.stream,
        line: entry.line,
      })),
    };
    let url = '';
    try {
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      url = URL.createObjectURL(blob);
    } catch (error) {
      toast(`Không tạo được file JSON: ${error.message || 'lỗi không rõ'}`, 'danger');
      return;
    }
    const link = h('a', { href: url, download: `onluyen-run-${run.id || 'log'}.json` });
    root.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function visibleLines() {
    const lines = feed && feed.state ? feed.state.lines : [];
    const filtered = filter === 'error' ? lines.filter(isErroneousLine) : lines;
    return filtered.slice(-CONSOLE_LIMIT);
  }

  function renderConsole() {
    const filterButtonsInCard = consoleCard.querySelectorAll('[aria-pressed]');
    if (filterButtonsInCard.length >= 2) {
      filterButtonsInCard[0].setAttribute('aria-pressed', filter === 'all' ? 'true' : 'false');
      filterButtonsInCard[1].setAttribute('aria-pressed', filter === 'error' ? 'true' : 'false');
    }
    const shown = visibleLines();
    if (shown.length === 0) {
      consoleEl.replaceChildren(
        h('p', { class: 'screen-runs__console-empty', text: 'Chưa có dòng log nào.' }),
      );
      consoleNote.textContent = filter === 'error' ? 'Đang lọc: chỉ dòng lỗi.' : '';
      return;
    }
    consoleEl.replaceChildren(
      ...shown.map((entry) =>
        h(
          'div',
          { class: `screen-runs__log${isErroneousLine(entry) ? ' screen-runs__log--err' : ''}` },
          h('span', { class: 'screen-runs__log-time', text: entry.ts ? fmtTime(entry.ts) : '' }),
          h('span', { class: 'screen-runs__log-text', text: entry.line }),
        ),
      ),
    );
    const totalLines = feed && feed.state ? feed.state.lines.length : 0;
    consoleNote.textContent =
      filter === 'error'
        ? `Đang lọc: chỉ dòng lỗi · ${fmtNumber(shown.length)}/${fmtNumber(totalLines)} dòng (giữ tối đa ${CONSOLE_LIMIT}).`
        : `Hiển thị ${fmtNumber(shown.length)}/${fmtNumber(totalLines)} dòng gần nhất (giữ tối đa ${CONSOLE_LIMIT}).`;
    if (autoScroll) consoleEl.scrollTop = consoleEl.scrollHeight;
  }

  function renderPrompt(run) {
    const wp = run && run.status === 'running' ? run.waitingPrompt : null;
    if (!wp) {
      if (renderedPromptKey) {
        renderedPromptKey = '';
        promptDraft = '';
        sendingPromptInput = false;
        cachedPromptImages = [];
        promptHost.replaceChildren();
      }
      return;
    }

    const baseKey = `${run.id}:${wp.testId || ''}:${wp.missingCount || 0}`;
    const nextKey = `${baseKey}:${sendingPromptInput ? '1' : '0'}`;
    if (nextKey === renderedPromptKey) return;
    const isSamePrompt = renderedPromptKey.startsWith(`${baseKey}:`);
    if (!isSamePrompt) {
      promptDraft = '';
      cachedPromptImages = [];
    }
    renderedPromptKey = nextKey;

    const imagesHost = h('div', { class: 'screen-runs__prompt-images' });
    function renderPromptImagesList(images) {
      if (!images || !images.length) {
        imagesHost.replaceChildren();
        return;
      }
      const head = h(
        'div',
        { class: 'screen-runs__prompt-images-head' },
        h('span', {
          class: 'screen-runs__field-label',
          text: `Ảnh đính kèm của đề (${fmtNumber(images.length)})`,
        }),
        images.length > 1
          ? h(
              'button',
              {
                type: 'button',
                class: 'olk-btn olk-btn--ghost',
                disabled: sendingPromptInput,
                'on:click': () => {
                  images.forEach((img, idx) => {
                    setTimeout(() => {
                      const link = h('a', {
                        href: `${img.url}?download=1`,
                        download: img.name,
                      });
                      root.append(link);
                      link.click();
                      link.remove();
                    }, idx * 180);
                  });
                  toast(`Đang tải ${fmtNumber(images.length)} ảnh…`, 'ok');
                },
              },
              'Tải tất cả ảnh',
            )
          : null,
      );
      const grid = h(
        'div',
        { class: 'screen-runs__prompt-image-grid' },
        images.map((img) =>
          h(
            'div',
            { class: 'screen-runs__prompt-image-card' },
            h('img', {
              class: 'screen-runs__prompt-thumb',
              src: img.url,
              alt: img.name,
              loading: 'lazy',
            }),
            h('span', { class: 'olk-mono screen-runs__prompt-image-name', text: img.name }),
            h(
              'div',
              { class: 'olk-toolbar' },
              h(
                'a',
                {
                  class: 'olk-btn olk-btn--ghost',
                  href: img.url,
                  target: '_blank',
                  rel: 'noopener',
                },
                'Xem',
              ),
              h(
                'a',
                {
                  class: 'olk-btn olk-btn--ghost',
                  href: `${img.url}?download=1`,
                  download: img.name,
                },
                'Tải ảnh',
              ),
            ),
          ),
        ),
      );
      imagesHost.replaceChildren(head, grid);
    }
    if (cachedPromptImages.length) renderPromptImagesList(cachedPromptImages);

    const textarea = h('textarea', {
      class: 'olk-input screen-runs__prompt-input',
      rows: '6',
      autocomplete: 'off',
      spellcheck: 'false',
      placeholder: 'Dán JSON đáp án trả về từ ChatGPT / Claude / Gemini Web vào đây…',
      disabled: sendingPromptInput,
    });
    textarea.value = promptDraft;
    textarea.addEventListener('input', () => {
      promptDraft = textarea.value;
    });

    const copyPromptBtn = h(
      'button',
      {
        type: 'button',
        class: 'olk-btn olk-btn--ghost',
        disabled: sendingPromptInput,
        'on:click': async () => {
          try {
            const payload = await api.apiGet(`/api/runs/${encodeURIComponent(run.id)}/prompt`);
            await navigator.clipboard.writeText(payload.prompt || '');
            toast('Đã sao chép toàn bộ prompt vào clipboard.', 'ok');
          } catch (error) {
            toast(`Không sao chép được prompt: ${error.message || 'lỗi không rõ'}`, 'danger');
          }
        },
      },
      'Sao chép prompt',
    );

    const downloadPromptBtn = h(
      'button',
      {
        type: 'button',
        class: 'olk-btn olk-btn--ghost',
        disabled: sendingPromptInput,
        'on:click': async () => {
          let url = '';
          try {
            const payload = await api.apiGet(`/api/runs/${encodeURIComponent(run.id)}/prompt`);
            const blob = new Blob([String(payload.prompt || '')], { type: 'text/plain; charset=utf-8' });
            url = URL.createObjectURL(blob);
            const filename = `${wp.testId || 'exam'}-prompt.txt`;
            const link = h('a', { href: url, download: filename });
            root.append(link);
            link.click();
            link.remove();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
            toast(`Đã tải ${filename}.`, 'ok');
          } catch (error) {
            if (url) URL.revokeObjectURL(url);
            toast(`Không tải được prompt: ${error.message || 'lỗi không rõ'}`, 'danger');
          }
        },
      },
      'Tải prompt (.txt)',
    );

    const submitPromptBtn = h(
      'button',
      {
        type: 'button',
        class: 'olk-btn olk-btn--primary',
        disabled: sendingPromptInput,
        'on:click': async () => {
          const text = textarea.value.trim();
          if (!text) {
            toast('Hãy dán JSON đáp án trước khi gửi.', 'warn');
            return;
          }
          sendingPromptInput = true;
          renderPrompt(run);
          try {
            await api.apiPost(`/api/runs/${encodeURIComponent(run.id)}/input`, { text });
            promptDraft = '';
            toast('Đã gửi JSON đáp án cho lượt chạy.', 'ok');
          } catch (error) {
            sendingPromptInput = false;
            renderPrompt(run);
            toast(`Không gửi được JSON: ${error.message || 'lỗi không rõ'}`, 'danger');
          }
        },
      },
      sendingPromptInput ? 'Đang gửi…' : 'Gửi JSON đáp án',
    );

    const skipPromptBtn = h(
      'button',
      {
        type: 'button',
        class: 'olk-btn olk-btn--danger',
        disabled: sendingPromptInput,
        'on:click': async () => {
          sendingPromptInput = true;
          renderPrompt(run);
          try {
            await api.apiPost(`/api/runs/${encodeURIComponent(run.id)}/input`, { skip: true });
            promptDraft = '';
            toast('Đã bỏ qua bước dán JSON cho bài hiện tại.', 'warn');
          } catch (error) {
            sendingPromptInput = false;
            renderPrompt(run);
            toast(`Không bỏ qua được: ${error.message || 'lỗi không rõ'}`, 'danger');
          }
        },
      },
      'Bỏ qua (SKIP)',
    );

    const metaParts = [
      wp.testId ? `Bài ${wp.testId}` : null,
      wp.missingCount ? `${fmtNumber(wp.missingCount)} câu thiếu` : null,
      wp.charCount ? `${fmtNumber(wp.charCount)} ký tự` : null,
      wp.copied ? 'Đã copy clipboard' : null,
    ].filter(Boolean);

    promptHost.replaceChildren(
      h(
        'section',
        { class: 'olk-card screen-runs__prompt-card', 'aria-live': 'polite' },
        h(
          'div',
          { class: 'olk-card__head' },
          h('h2', { class: 'olk-card__title', text: 'Đang chờ dán JSON đáp án' }),
          h('span', { class: 'olk-chip olk-chip--warn', text: 'Cần thao tác' }),
        ),
        h(
          'div',
          { class: 'olk-card__body screen-runs__prompt-body' },
          metaParts.length ? h('p', { class: 'screen-runs__field-hint', text: metaParts.join(' · ') }) : null,
          imagesHost,
          textarea,
          h('div', { class: 'olk-toolbar' }, copyPromptBtn, downloadPromptBtn, submitPromptBtn, skipPromptBtn),
        ),
      ),
    );
    if (!isSamePrompt) {
      api
        .apiGet(`/api/runs/${encodeURIComponent(run.id)}/prompt`)
        .then((payload) => {
          if (!alive || !renderedPromptKey.startsWith(`${baseKey}:`)) return;
          const imgs = Array.isArray(payload?.images) ? payload.images : [];
          cachedPromptImages = imgs;
          renderPromptImagesList(imgs);
        })
        .catch(() => {});
      if (typeof promptHost.scrollIntoView === 'function') {
        promptHost.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    }
  }

  function renderIdle() {
    statusHost.replaceChildren(
      h(
        'div',
        { class: 'screen-runs__status-row' },
        h('span', { class: 'screen-runs__status-meta', text: 'Chưa có lượt chạy nào đang mở.' }),
      ),
    );
    lanesHost.replaceChildren(
      h(
        'div',
        { class: 'screen-runs__steps' },
        h('h3', { class: 'screen-runs__steps-title', text: 'Chưa có lượt chạy — làm theo 3 bước' }),
        h(
          'ol',
          { class: 'screen-runs__steps-list' },
          h('li', { text: 'Thêm và bật tài khoản trong kho (màn Tài khoản).' }),
          h('li', { text: 'Dán danh sách đề cần chạy (màn Thử nghiệm).' }),
          h('li', { text: 'Quay lại đây, chọn chế độ rồi bấm "Bắt đầu chạy" (mặc định là chạy thử, chưa nộp bài).' }),
        ),
        h(
          'div',
          { class: 'olk-toolbar' },
          h('button', { type: 'button', class: 'olk-btn olk-btn--ghost', 'on:click': () => go('accounts') }, 'Mở Tài khoản'),
          h('button', { type: 'button', class: 'olk-btn olk-btn--ghost', 'on:click': () => go('tests') }, 'Mở Thử nghiệm'),
        ),
      ),
    );
    renderedPromptKey = '';
    promptDraft = '';
    sendingPromptInput = false;
    cachedPromptImages = [];
    promptHost.replaceChildren();
    summaryHost.replaceChildren();
    consoleCard.hidden = true;
  }

  function renderLive() {
    if (!alive) return;
    const run = feed && feed.state ? feed.state.run : null;
    if (!run) {
      renderIdle();
      return;
    }
    consoleCard.hidden = false;
    renderStatus(run);
    renderLanes(run);
    renderPrompt(run);
    renderSummary(run);
    renderConsole();
  }

  const accountsField = h(
    'fieldset',
    { class: 'screen-runs__field' },
    h('legend', { class: 'screen-runs__legend-title', text: 'Tài khoản' }),
    accountsHint,
    accountsHost,
  );

  const form = h(
    'section',
    { class: 'olk-card screen-runs__form', 'aria-labelledby': 'runs-form-title' },
    h(
      'div',
      { class: 'olk-card__head' },
      h('h2', { class: 'olk-card__title', id: 'runs-form-title', text: 'Tạo lượt chạy' }),
    ),
    h(
      'div',
      { class: 'olk-card__body' },
      accountsField,
      h(
        'fieldset',
        { class: 'screen-runs__field' },
        h('legend', { class: 'screen-runs__legend-title', text: 'Danh sách đề' }),
        linksHost,
      ),
      h(
        'div',
        { class: 'screen-runs__fields' },
        h(
          'div',
          { class: 'olk-field' },
          h('label', { class: 'screen-runs__field-label', for: 'runs-mode' }, 'Chế độ'),
          modeSelect,
          modeHint,
        ),
        h(
          'div',
          { class: 'olk-field' },
          h('label', { class: 'screen-runs__field-label', for: 'runs-concurrency' }, 'Số chạy song song'),
          concurrencySelect,
        ),
        h(
          'label',
          { class: 'screen-runs__check', for: 'runs-prescan' },
          prescanBox,
          h('span', { text: 'Mở trước (prescan) để bắt đề nhanh hơn' }),
        ),
        h(
          'label',
          { class: 'screen-runs__check', for: 'runs-dryrun' },
          dryRunBox,
          h('span', { text: 'Chạy thử (dry-run) — điền nhưng không nộp bài' }),
        ),
      ),
      submissionTargets.element,
      h(
        'div',
        { class: 'screen-runs__gate' },
        h(
          'label',
          { class: 'screen-runs__check screen-runs__check--danger', for: 'runs-submit' },
          submitBox,
          h('span', { text: 'Nộp bài thật — không thể hoàn tác' }),
        ),
        h('p', {
          class: 'screen-runs__field-hint',
          id: 'runs-nop-hint',
          text: `Để mở khoá, gõ đúng chữ ${REQUIRED_TEXT} (in hoa) vào ô bên dưới.`,
        }),
        nopInput,
        nopError,
      ),
      formErrorEl,
      h(
        'div',
        { class: 'olk-toolbar' },
        startButton,
      ),
    ),
  );

  const screen = h(
    'div',
    { class: 'screen-runs' },
    h(
      'div',
      { class: 'olk-header' },
      h('h1', { class: 'olk-header__title', text: 'Lượt chạy' }),
      h('p', {
        class: 'olk-header__sub',
        text: 'Tạo lượt chạy, theo dõi từng tài khoản theo từng bài, xem log và dừng khi cần.',
      }),
    ),
    h('div', { class: 'screen-runs__grid' }, form,
      h(
        'section',
        { class: 'screen-runs__live', 'aria-label': 'Theo dõi lượt chạy' },
        h('section', { class: 'olk-card' }, h('div', { class: 'olk-card__body' }, statusHost, lanesHost)),
        promptHost,
        consoleCard,
        summaryHost,
      ),
    ),
  );

  root.append(screen);

  startButton.addEventListener('click', () => {
    start();
  });

  async function start() {
    if (starting || !alive) return;
    setFormError('');
    const accountIds = Array.from(selected).filter(Boolean);
    if (accountIds.length === 0) {
      setFormError('Chọn ít nhất một tài khoản đang bật trước khi bắt đầu.');
      return;
    }
    if (!links || links.count === 0) {
      setFormError('Danh sách liên kết đang trống — thêm đề ở màn Thử nghiệm trước.');
      return;
    }
    const submit = submitBox.checked;
    if (submit && nopInput.value.trim() !== REQUIRED_TEXT) {
      setFormError(`Không thể nộp bài thật: chưa gõ đúng chữ ${REQUIRED_TEXT}.`);
      return;
    }
    const planned = submissionTargets.read();
    if (planned.error) {
      setFormError(planned.error);
      return;
    }

    const body = {
      accounts: accountIds,
      mode: modeSelect.value,
      concurrency: num(concurrencySelect.value, 2),
      prescan: prescanBox.checked,
      dryRun: dryRunBox.checked,
      submit,
    };
    if (targetsEdited) body.submissionTargets = planned.value;
    if (submit) body.confirm = REQUIRED_TEXT;

    starting = true;
    startButton.disabled = true;
    startButton.textContent = 'Đang khởi động…';
    try {
      const result = await api.apiPost('/api/runs', body);
      const run = result && result.run ? result.run : null;
      if (run && run.id && feed && typeof feed.attach === 'function') feed.attach(run.id);
      toast(submit ? 'Đã bắt đầu lượt chạy có nộp bài.' : 'Đã bắt đầu lượt chạy thử.', 'ok');
    } catch (error) {
      if (error && error.code === 'RUN_ACTIVE') {
        try {
          const runs = await api.apiGet('/api/runs');
          const active = runs && runs.active ? runs.active : null;
          if (active && active.id && feed && typeof feed.attach === 'function') {
            feed.attach(active.id);
            toast('Đang có lượt chạy khác — đã gắn vào lượt hiện tại.', 'warn');
          } else {
            setFormError('Đang có lượt chạy khác nhưng không gắn được. Tải lại trang.');
          }
        } catch (_error) {
          setFormError('Đang có lượt chạy khác — mở lại màn này để theo dõi.');
        }
      } else {
        setFormError(error.message || 'Không bắt đầu được lượt chạy.');
      }
    } finally {
      starting = false;
      if (alive) {
        startButton.textContent = 'Bắt đầu chạy';
        syncStart();
      }
    }
  }

  let pendingRender = false;
  function scheduleLive() {
    if (pendingRender || !alive) return;
    pendingRender = true;
    liveRaf(() => {
      pendingRender = false;
      renderLive();
    });
  }

  let unsubscribe = () => {};
  if (feed && typeof feed.subscribe === 'function') {
    unsubscribe = feed.subscribe(scheduleLive);
  }

  api.apiGet('/api/config').then(({ config }) => {
    if (alive && !targetsEdited) submissionTargets.set(config?.submissionTargets);
  }).catch(() => {});

  api
    .apiGet('/api/runs')
    .then((result) => {
      if (!alive) return;
      const active = result && result.active ? result.active : null;
      if (active && active.id && feed && typeof feed.attach === 'function') {
        feed.attach(active.id);
      }
    })
    .catch(() => {})
    .finally(() => {
      if (alive) scheduleLive();
    });

  loadAccounts();
  loadLinks();
  renderIdle();

  return {
    unmount() {
      alive = false;
      unsubscribe();
    },
  };
}
