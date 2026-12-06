import { h } from '../components/dom.js';

export const meta = { id: 'tests', title: 'Bài kiểm tra', icon: '▤' };

const FILE_NAME = 'bulk-tests.txt';
const ID_PATTERN = /\/(?:tests?|practices)\/(?:(?:practice|step|docx|history|result)\/)?([0-9a-f]{24})(?=[/?#]|$)/i;
const FILTERS = [
  { id: 'all', label: 'Tất cả' },
  { id: 'cached', label: 'Có cache' },
  { id: 'missing', label: 'Thiếu cache' },
  { id: 'warn', label: 'Có cảnh báo' },
];

export function mount(root, ctx) {
  const ui = ctx.components;
  const { apiGet, apiPut } = ctx.api;
  const { format, toast } = ctx;

  const state = {
    alive: true,
    serverText: '',
    draft: '',
    serverIds: new Set(),
    file: FILE_NAME,
    linksCount: 0,
    linksLoading: true,
    linksError: null,
    testsLoading: true,
    testsError: null,
    tests: [],
    filter: 'all',
    selected: new Set(),
    saving: false,
    editorBuilt: false,
    saveResult: null,
    analysis: { invalid: [], duplicates: [], entries: [], hasNew: false, already: 0 },
    textarea: null,
    saveBtn: null,
    validationHost: null,
    statsHost: null,
    resultHost: null,
    filterButtons: new Map(),
    cardChecks: new Map(),
    selectAll: null,
    runBtn: null,
    countLabel: null,
  };

  const wrap = h('div', { class: 'screen-tests' });
  const summaryHost = h('div', {
    class: 'screen-tests__summary',
    role: 'group',
    'aria-label': 'Tổng quan độ phủ bài kiểm tra',
  });
  const editorHost = h('div', { class: 'screen-tests__editor-host' });
  const toolbarHost = h('div', { class: 'screen-tests__toolbar-host' });
  const cardsHost = h('div', { class: 'screen-tests__cards', role: 'list' });

  wrap.append(summaryHost, editorHost, toolbarHost, cardsHost);
  root.append(wrap);

  loadAll();

  return {
    unmount() {
      state.alive = false;
    },
  };

  function errorMessage(error) {
    if (error && typeof error.message === 'string' && error.message) return error.message;
    return 'Đã xảy ra lỗi không xác định.';
  }

  function numberOr(value, fallback) {
    const number = Number(value);
    return Number.isFinite(number) ? number : fallback;
  }

  function normalizeText(value) {
    return String(value == null ? '' : value).replace(/\r\n/g, '\n');
  }

  function truncate(value, max) {
    const text = String(value == null ? '' : value);
    if (text.length <= max) return text;
    return `${text.slice(0, Math.max(1, max - 1))}…`;
  }

  function testIdFromUrl(value) {
    const match = String(value == null ? '' : value).match(ID_PATTERN);
    return match ? match[1].toLowerCase() : '';
  }

  function idOf(test) {
    return String((test && (test.testId || testIdFromUrl(test.url))) || '');
  }

  function keyOf(test) {
    return idOf(test) || String((test && test.url) || '');
  }

  async function loadAll() {
    await Promise.allSettled([loadLinks(), loadTests()]);
    focusIfEmpty();
  }

  async function loadLinks(options = {}) {
    const silent = options.silent === true;
    state.linksLoading = true;
    if (!silent && !state.editorBuilt) {
      editorHost.replaceChildren(ui.skeletonRows(2));
    }
    try {
      const data = await apiGet('/api/links');
      state.linksError = null;
      state.serverText = normalizeText(data && data.text);
      state.file = (data && data.file) || state.file;
      state.linksCount = numberOr(data && data.count, 0);
      state.serverIds = new Set(validIds(state.serverText));
      state.draft = state.serverText;
      state.linksLoading = false;
      buildEditor();
      if (state.textarea) state.textarea.value = state.draft;
      updateEditor();
      if (state.saveResult) renderSaveResult(state.saveResult);
    } catch (error) {
      state.linksLoading = false;
      state.linksError = error;
      state.editorBuilt = false;
      state.textarea = null;
      editorHost.replaceChildren(
        errorCard(`Không đọc được ${FILE_NAME}: ${errorMessage(error)}`, () => loadLinks()),
      );
    }
  }

  async function loadTests(options = {}) {
    const silent = options.silent === true;
    state.testsLoading = true;
    if (!silent) cardsHost.replaceChildren(ui.skeletonRows(3));
    try {
      const data = await apiGet('/api/tests');
      state.testsError = null;
      state.tests = Array.isArray(data && data.tests) ? data.tests : [];
      if (data && data.links) {
        state.file = data.links.file || state.file;
        state.linksCount = numberOr(data.links.count, state.linksCount);
      }
      state.testsLoading = false;
      pruneSelection();
      renderPanel();
    } catch (error) {
      state.testsLoading = false;
      state.testsError = error;
      summaryHost.replaceChildren();
      toolbarHost.replaceChildren();
      cardsHost.replaceChildren(
        errorCard(`Không tải được danh sách bài kiểm tra: ${errorMessage(error)}`, () => loadTests()),
      );
    }
  }

  function validIds(text) {
    const ids = [];
    normalizeText(text).split('\n').forEach((rawLine) => {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) return;
      if (linkError(line)) return;
      const id = testIdFromUrl(line);
      if (id) ids.push(id);
    });
    return ids;
  }

  function linkError(raw) {
    let url;
    try {
      url = new URL(raw);
    } catch (_error) {
      return 'Không phải URL hợp lệ (cần đủ tên miền).';
    }
    if (url.protocol !== 'https:') return 'Phải dùng https.';
    if (url.hostname.toLowerCase() !== 'app.onluyen.vn') return 'Không thuộc tên miền app.onluyen.vn.';
    if (!ID_PATTERN.test(url.pathname)) {
      return 'Không thấy mã đề 24 ký tự hex trong đường dẫn (test/<mã đề>).';
    }
    return null;
  }

  function analyze(text) {
    const invalid = [];
    const duplicates = [];
    const entries = [];
    const seen = new Map();
    let already = 0;
    const lines = normalizeText(text).split('\n');
    lines.forEach((rawLine, index) => {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) return;
      const reason = linkError(line);
      if (reason) {
        invalid.push({ number: index + 1, line, reason });
        return;
      }
      const id = testIdFromUrl(line);
      if (seen.has(id)) {
        duplicates.push({ number: index + 1, line, first: seen.get(id) });
        return;
      }
      seen.set(id, index + 1);
      if (state.serverIds.has(id)) already += 1;
      else entries.push({ number: index + 1, line, id });
    });
    return { invalid, duplicates, entries, already, hasNew: entries.length > 0 };
  }

  function buildEditor() {
    if (state.editorBuilt) return;
    const textarea = h('textarea', {
      id: 'bulk-links-input',
      class: 'olk-input screen-tests__textarea',
      rows: '8',
      spellcheck: 'false',
      autocomplete: 'off',
      'aria-describedby': 'bulk-links-hint bulk-links-validation',
      placeholder: 'app.onluyen.vn/school/test/0123456789abcdef01234567',
    });
    const validationHost = h('div', {
      class: 'screen-tests__validation',
      id: 'bulk-links-validation',
      'aria-live': 'polite',
    });
    const statsHost = h('p', { class: 'screen-tests__stats' });
    const resultHost = h('div', { class: 'screen-tests__save-result', role: 'status', 'aria-live': 'polite' });
    const saveBtn = h('button', { type: 'button', class: 'olk-btn olk-btn--primary' }, `Lưu vào ${FILE_NAME}`);
    const reloadBtn = h(
      'button',
      { type: 'button', class: 'olk-btn olk-btn--ghost', 'on:click': () => loadLinks() },
      'Tải lại tệp',
    );

    textarea.addEventListener('input', () => {
      state.draft = textarea.value;
      state.saveResult = null;
      if (resultHost) resultHost.replaceChildren();
      updateEditor();
    });
    saveBtn.addEventListener('click', save);
    textarea.value = state.draft;

    state.textarea = textarea;
    state.saveBtn = saveBtn;
    state.validationHost = validationHost;
    state.statsHost = statsHost;
    state.resultHost = resultHost;
    state.editorBuilt = true;

    const card = h(
      'section',
      { class: 'olk-card screen-tests__editor' },
      h(
        'div',
        { class: 'olk-card__head screen-tests__editor-head' },
        h(
          'div',
          { class: 'screen-tests__editor-title' },
          h('h2', { class: 'olk-card__title', text: 'Liên kết đề sẽ chạy' }),
          h('code', { class: 'screen-tests__path', text: state.file }),
        ),
        h('span', { class: 'screen-tests__hint', text: 'Sửa trực tiếp tệp trên đĩa nếu cần xóa dòng.' }),
      ),
      h(
        'div',
        { class: 'olk-card__body' },
        h('p', { class: 'screen-tests__hint', id: 'bulk-links-hint' },
          'Mỗi dòng một liên kết dạng app.onluyen.vn/school/test/<mã 24 ký tự hex>; chấp nhận thêm practice/ trước mã đề. Dòng bắt đầu bằng # là ghi chú. Lưu chỉ thêm liên kết mới vào tệp, không xóa dòng cũ.',
        ),
        textarea,
        statsHost,
        validationHost,
        h('div', { class: 'screen-tests__editor-actions' }, saveBtn, reloadBtn),
        resultHost,
      ),
    );
    editorHost.replaceChildren(card);
    updateEditor();
  }

  function updateEditor() {
    if (!state.editorBuilt) return;
    const analysis = analyze(state.draft);
    state.analysis = analysis;
    renderValidation(analysis);
    if (state.statsHost) {
      const lineCount = analysis.entries.length + analysis.already + analysis.invalid.length + analysis.duplicates.length;
      state.statsHost.textContent = `${lineCount} dòng liên kết · ${analysis.entries.length} mới · ${analysis.already} đã có trong tệp`;
    }
    if (state.saveBtn) {
      const blocked = analysis.invalid.length > 0;
      state.saveBtn.disabled = state.saving || blocked || !analysis.hasNew;
      state.saveBtn.textContent = state.saving ? 'Đang lưu…' : `Lưu vào ${FILE_NAME}`;
      state.saveBtn.title = blocked
        ? 'Sửa các dòng chưa nhận diện trước khi lưu.'
        : analysis.hasNew
          ? 'Thêm các liên kết mới vào tệp.'
          : 'Không có liên kết mới để thêm.';
    }
  }

  function renderValidation(analysis) {
    const host = state.validationHost;
    if (!host) return;
    const nodes = [];
    if (analysis.invalid.length > 0) {
      nodes.push(
        h('div', { class: 'screen-tests__invalid' },
          h('p', { class: 'screen-tests__invalid-title', text: `${analysis.invalid.length} dòng chưa nhận diện:` }),
          h('ul', { class: 'screen-tests__invalid-list' },
            analysis.invalid.map((item) =>
              h('li', { class: 'screen-tests__invalid-item' },
                h('span', { class: 'olk-mono', text: `Dòng ${item.number}` }),
                h('span', { class: 'screen-tests__invalid-line', title: item.line, text: truncate(item.line, 72) }),
                h('span', { class: 'screen-tests__hint', text: item.reason }),
              ),
            ),
          ),
        ),
      );
    }
    if (analysis.duplicates.length > 0) {
      nodes.push(
        h('div', { class: 'screen-tests__duplicates' },
          h('p', { class: 'screen-tests__duplicates-title', text: `${analysis.duplicates.length} dòng trùng mã đề (sẽ bị bỏ qua):` }),
          h('ul', { class: 'screen-tests__invalid-list' },
            analysis.duplicates.slice(0, 10).map((item) =>
              h('li', { class: 'screen-tests__invalid-item' },
                h('span', { class: 'olk-mono', text: `Dòng ${item.number}` }),
                h('span', { class: 'screen-tests__invalid-line', title: item.line, text: truncate(item.line, 72) }),
                h('span', { class: 'screen-tests__hint', text: `trùng dòng ${item.first}` }),
              ),
            ),
            analysis.duplicates.length > 10
              ? h('li', { class: 'screen-tests__hint', text: `… và ${analysis.duplicates.length - 10} dòng nữa.` })
              : null,
          ),
        ),
      );
    }
    if (analysis.hasNew && analysis.invalid.length === 0) {
      nodes.push(h('p', { class: 'screen-tests__ok', text: `${analysis.entries.length} liên kết mới hợp lệ, sẵn sàng lưu.` }));
    } else if (analysis.already > 0 && analysis.entries.length === 0 && analysis.invalid.length === 0 && analysis.duplicates.length === 0) {
      nodes.push(h('p', { class: 'screen-tests__hint', text: 'Mọi liên kết trong khung đã có trong tệp — không có gì để thêm.' }));
    }
    host.replaceChildren(...nodes);
    if (state.textarea) {
      if (analysis.invalid.length > 0) state.textarea.setAttribute('aria-invalid', 'true');
      else state.textarea.removeAttribute('aria-invalid');
    }
  }

  async function save() {
    if (state.saving) return;
    const analysis = analyze(state.draft);
    if (analysis.invalid.length > 0) {
      toast('Còn dòng chưa nhận diện — sửa trước khi lưu.', 'warn');
      return;
    }
    if (!analysis.hasNew) {
      toast('Không có liên kết mới để thêm.', 'info');
      return;
    }
    state.saving = true;
    updateEditor();
    try {
      const data = await apiPut('/api/links', { text: state.draft });
      state.saveResult = data || {};
      state.saving = false;
      await loadLinks({ silent: true });
      await loadTests({ silent: true });
      renderSaveResult(state.saveResult);
      const added = numberOr(state.saveResult.added, 0);
      toast(added > 0 ? `Đã thêm ${added} liên kết vào ${FILE_NAME}.` : 'Tệp không thay đổi.', added > 0 ? 'ok' : 'warn');
    } catch (error) {
      state.saving = false;
      updateEditor();
      if (state.resultHost) {
        state.resultHost.replaceChildren(
          h('p', { class: 'screen-tests__invalid-title', text: `Không lưu được: ${errorMessage(error)}` }),
        );
      }
      toast('Không lưu được danh sách liên kết.', 'danger');
    }
  }

  function renderSaveResult(data) {
    const host = state.resultHost;
    if (!host) return;
    const added = numberOr(data && data.added, 0);
    const duplicates = numberOr(data && data.duplicates, 0);
    const invalid = data && Array.isArray(data.invalid) ? data.invalid : [];
    const tone = added > 0 ? 'ok' : 'warn';
    host.replaceChildren(
      h('p', { class: `screen-tests__save-line screen-tests__save-line--${tone}` },
        `Đã thêm ${added} · Trùng bị bỏ qua ${duplicates} · Không hợp lệ ${invalid.length}`,
      ),
      invalid.length > 0
        ? h('ul', { class: 'screen-tests__invalid-list' },
            invalid.map((item) =>
              h('li', { class: 'screen-tests__invalid-item' },
                h('span', { class: 'screen-tests__invalid-line', title: item.line, text: truncate(item.line, 72) }),
                h('span', { class: 'screen-tests__hint', text: String(item.reason || 'không hợp lệ') }),
              ),
            ),
          )
        : null,
      h('p', { class: 'screen-tests__hint', text: `Tệp nguồn: ${state.file}. Lưu chỉ thêm dòng mới; muốn xóa hãy sửa tệp trực tiếp.` }),
    );
  }

  function focusEditor() {
    if (state.textarea && state.textarea.isConnected) state.textarea.focus();
  }

  function focusIfEmpty() {
    if (!state.testsError && !state.linksError && state.tests.length === 0) focusEditor();
  }

  function pruneSelection() {
    const available = new Set(state.tests.map(keyOf));
    for (const id of Array.from(state.selected)) {
      if (!available.has(id)) state.selected.delete(id);
    }
  }

  function issueCount(test) {
    return test && test.match && Array.isArray(test.match.issues) ? test.match.issues.length : 0;
  }

  function hasWarnings(test) {
    return issueCount(test) > 0 || !!(test && test.match && test.match.ok === false);
  }

  function cacheFull(test) {
    const cache = test && test.cache;
    if (!cache || !cache.exists) return false;
    const questions = numberOr(cache.questionCount, 0);
    const answers = numberOr(cache.answerCount, 0);
    return questions > 0 && answers >= questions;
  }

  function filteredTests() {
    if (state.filter === 'cached') return state.tests.filter(cacheFull);
    if (state.filter === 'missing') return state.tests.filter((test) => !test.cache || !test.cache.exists);
    if (state.filter === 'warn') return state.tests.filter(hasWarnings);
    return state.tests;
  }

  function counts() {
    const total = state.tests.length;
    const cached = state.tests.filter(cacheFull).length;
    const warned = state.tests.filter(hasWarnings).length;
    const missing = state.tests.filter((test) => !test.cache || !test.cache.exists).length;
    return { total, cached, warned, missing };
  }

  function renderPanel() {
    renderSummary();
    renderToolbar();
    renderCards();
  }

  function renderSummary() {
    const { total, cached, warned, missing } = counts();
    summaryHost.replaceChildren(
      kpi('Tổng bài', String(total), 'Số liên kết hợp lệ trong tệp'),
      kpi('Đủ cache', String(cached), 'Có câu hỏi và đáp án đã xác minh'),
      kpi('Có cảnh báo', String(warned), 'Báo cáo khớp đề ghi nhận vấn đề'),
      kpi('Chưa cache', String(missing), 'Chưa có tệp cache cho bài này'),
      h('div', { class: 'screen-tests__coverage' }, coverageBar(total, cached)),
    );
  }

  function kpi(label, value, hint) {
    return h(
      'div',
      { class: 'olk-kpi' },
      h('span', { class: 'olk-kpi__label', text: label }),
      h('span', { class: 'olk-kpi__value', text: value }),
      hint ? h('span', { class: 'olk-kpi__hint', text: hint }) : null,
    );
  }

  function coverageBar(total, cached) {
    const bullet = ui.createBulletBar({
      label: 'Độ phủ cache',
      value: cached,
      max: total,
      targetText: `${cached}/${total} bài có đủ câu hỏi và đáp án`,
    });
    return bullet && bullet.el ? bullet.el : bullet;
  }

  function renderToolbar() {
    const { total, cached, warned, missing } = counts();
    const numbers = { all: total, cached, missing, warn: warned };
    state.filterButtons = new Map();
    const filterButtons = FILTERS.map((filter) => {
      const button = h(
        'button',
        {
          type: 'button',
          class: 'olk-btn olk-btn--ghost screen-tests__filter',
          'aria-pressed': state.filter === filter.id ? 'true' : 'false',
          'on:click': () => setFilter(filter.id),
        },
        `${filter.label} (${numbers[filter.id]})`,
      );
      state.filterButtons.set(filter.id, button);
      return button;
    });

    const filtered = filteredTests();
    const selectAll = h('input', {
      type: 'checkbox',
      class: 'screen-tests__check',
      'aria-label': 'Chọn tất cả bài đang hiện',
    });
    selectAll.addEventListener('change', () => {
      for (const test of filteredTests()) {
        if (selectAll.checked) state.selected.add(keyOf(test));
        else state.selected.delete(keyOf(test));
      }
      syncSelection();
    });
    state.selectAll = selectAll;

    const countLabel = h('span', { class: 'screen-tests__selected', text: `Đã chọn ${state.selected.size} bài` });
    state.countLabel = countLabel;
    const runBtn = h(
      'button',
      { type: 'button', class: 'olk-btn olk-btn--primary', 'on:click': runSelected },
      `Chạy các bài này (${state.selected.size})`,
    );
    state.runBtn = runBtn;

    toolbarHost.replaceChildren(
      h(
        'div',
        { class: 'screen-tests__toolbar' },
        h('div', { class: 'screen-tests__filters', role: 'group', 'aria-label': 'Lọc bài kiểm tra' }, filterButtons),
        h(
          'div',
          { class: 'screen-tests__bulk' },
          h('label', { class: 'screen-tests__select-all' }, selectAll, h('span', { text: 'Chọn tất cả đang hiện' })),
          countLabel,
          runBtn,
        ),
      ),
    );
    syncSelection();
  }

  function setFilter(next) {
    state.filter = next;
    for (const [id, button] of state.filterButtons) {
      button.setAttribute('aria-pressed', id === next ? 'true' : 'false');
    }
    renderCards();
  }

  function renderCards() {
    state.cardChecks = new Map();
    cardsHost.replaceChildren();
    if (state.testsLoading) {
      cardsHost.append(ui.skeletonRows(3));
      return;
    }
    if (state.testsError) {
      cardsHost.append(errorCard(`Không tải được danh sách bài kiểm tra: ${errorMessage(state.testsError)}`, () => loadTests()));
      return;
    }
    if (state.tests.length === 0) {
      cardsHost.append(emptyLinksCard());
      return;
    }
    const filtered = filteredTests();
    if (filtered.length === 0) {
      cardsHost.append(
        h('div', { class: 'olk-card' },
          h('div', { class: 'olk-card__body' },
            ui.emptyState({
              title: 'Không có bài khớp bộ lọc',
              hint: 'Bộ lọc hiện tại không chọn bài nào. Xem tất cả hoặc chọn bộ lọc khác.',
            }),
            h('button', { type: 'button', class: 'olk-btn olk-btn--ghost', 'on:click': () => setFilter('all') }, 'Bỏ lọc'),
          ),
        ),
      );
      return;
    }
    const cards = filtered.map((test) => buildCard(test));
    cardsHost.append(...cards);
    syncSelection();
  }

  function buildCard(test) {
    const id = idOf(test);
    const key = keyOf(test);
    const cache = test.cache || null;
    const match = test.match || null;
    const warnings = issueCount(test);
    const title = String(test.title || '').trim();
    const checkbox = h('input', {
      type: 'checkbox',
      class: 'screen-tests__check',
      'aria-label': `Chọn bài ${id || displayUrl(test.url)}`,
    });
    checkbox.checked = state.selected.has(key);
    checkbox.addEventListener('change', () => {
      if (checkbox.checked) state.selected.add(key);
      else state.selected.delete(key);
      syncSelection();
    });
    state.cardChecks.set(key, checkbox);

    const copy = h(
      'button',
      {
        type: 'button',
        class: 'screen-tests__id',
        title: id ? 'Bấm để sao chép mã đề' : 'Không đọc được mã đề',
        disabled: !id,
        'aria-label': id ? `Sao chép mã đề ${id}` : 'Không có mã đề',
        'on:click': () => copyId(id),
      },
      id || '—',
    );

    const issueButton = h(
      'button',
      {
        type: 'button',
        class: 'olk-btn olk-btn--ghost',
        'on:click': () => openIssues(test),
      },
      warnings > 0 ? `Xem ${warnings} cảnh báo` : 'Xem chi tiết khớp đề',
    );

    return h(
      'article',
      { class: `olk-card screen-tests__card${hasWarnings(test) ? ' screen-tests__card--warn' : ''}`, role: 'listitem' },
      h(
        'div',
        { class: 'screen-tests__card-body' },
        h(
          'div',
          { class: 'screen-tests__card-head' },
          h('label', { class: 'screen-tests__pick' },
            checkbox,
            h('span', { class: 'olk-sr-only', text: `Chọn ${id || displayUrl(test.url)}` }),
          ),
          h('span', { class: 'screen-tests__stt', text: `STT ${state.tests.indexOf(test) + 1}` }),
          cacheChip(cache),
        ),
        h('h3', { class: 'screen-tests__title', title: test.url || '', text: title ? truncate(title, 110) : displayUrl(test.url) }),
        h('div', { class: 'screen-tests__id-row' }, h('span', { class: 'screen-tests__label', text: 'Mã đề' }), copy),
        h(
          'div',
          { class: 'screen-tests__meta' },
          h('span', { class: 'screen-tests__label', text: 'Cache' },
            h('span', { class: 'screen-tests__value', text: cache && cache.exists
              ? `${numberOr(cache.questionCount, 0)} câu · ${numberOr(cache.answerCount, 0)} đáp án`
              : 'Chưa có tệp cache' }),
          ),
          h('span', { class: 'screen-tests__label', text: 'Cập nhật' },
            h('span', { class: 'screen-tests__value', text: cache && cache.updatedAt ? format.fmtDateTime(cache.updatedAt) : '—' }),
          ),
          h('span', { class: 'screen-tests__label', text: 'Khớp đề' },
            h('span', { class: 'screen-tests__value screen-tests__match' }, matchChip(match), h('span', {
              text: match ? ` ${numberOr(match.readyCount, 0)}/${numberOr(match.count, 0)}` : '',
            })),
          ),
          h('span', { class: 'screen-tests__label', text: 'Cảnh báo' },
            h('span', { class: 'screen-tests__value', text: warnings > 0 ? String(warnings) : 'Không' }),
          ),
        ),
        h('p', { class: 'screen-tests__url', title: test.url || '', text: displayUrl(test.url) }),
        h('div', { class: 'screen-tests__card-actions' }, issueButton),
      ),
    );
  }

  function cacheChip(cache) {
    if (!cache || !cache.exists) {
      return h('span', { class: 'olk-badge olk-badge--warn' }, 'Chưa cache');
    }
    const questions = numberOr(cache.questionCount, 0);
    const answers = numberOr(cache.answerCount, 0);
    if (questions > 0 && answers >= questions) {
      return h('span', { class: 'olk-badge olk-badge--ok' }, 'Đủ đáp án');
    }
    return h('span', { class: 'olk-badge olk-badge--warn' }, 'Thiếu đáp án');
  }

  function matchChip(match) {
    if (!match) return h('span', { class: 'olk-badge' }, 'Chưa có báo cáo');
    const issues = Array.isArray(match.issues) ? match.issues.length : 0;
    if (issues > 0) return h('span', { class: 'olk-badge olk-badge--warn' }, `${issues} cảnh báo`);
    if (match.ok === false) return h('span', { class: 'olk-badge olk-badge--danger' }, 'Chưa khớp');
    return h('span', { class: 'olk-badge olk-badge--ok' }, 'Đã khớp');
  }

  function displayUrl(value) {
    const text = String(value == null ? '' : value);
    if (!text) return '—';
    try {
      const url = new URL(text);
      return `${url.host}${url.pathname}`;
    } catch (_error) {
      return text;
    }
  }

  async function copyId(id) {
    if (!id) return;
    try {
      if (typeof navigator === 'undefined' || !navigator.clipboard || typeof navigator.clipboard.writeText !== 'function') {
        throw new Error('no clipboard');
      }
      await navigator.clipboard.writeText(id);
      toast(`Đã sao chép ${id}.`, 'ok');
    } catch (_error) {
      toast('Không sao chép được — hãy chọn mã đề và sao chép thủ công.', 'warn');
    }
  }

  function openIssues(test) {
    const match = test.match || {};
    const issues = Array.isArray(match.issues) ? match.issues : [];
    const shown = issues.slice(0, 20);
    const body = h(
      'div',
      { class: 'screen-tests__issues' },
      h('p', { class: 'screen-tests__hint', text: `Hiển thị ${shown.length}/${issues.length} cảnh báo đầu tiên.` }),
      shown.length === 0
        ? h('p', { class: 'screen-tests__hint', text: match.ok ? 'Báo cáo khớp đề không ghi cảnh báo nào.' : 'Chưa có báo cáo khớp đề cho bài này.' })
        : h('div', { class: 'screen-tests__issue-list' },
            shown.map((issue) =>
              h('div', { class: 'screen-tests__issue' },
                h('div', { class: 'screen-tests__issue-top' },
                  h('span', { class: 'screen-tests__issue-number', text: `Câu ${issue.number == null ? '—' : issue.number}` }),
                  h('code', { class: 'olk-mono', text: String(issue.code || '—') }),
                  issueChip(issue.status),
                ),
                h('p', { class: 'screen-tests__issue-reason', text: String(issue.reason || 'Không có lý do.') }),
              ),
            ),
          ),
    );
    ui.openDrawer({
      title: `Cảnh báo khớp đề — ${idOf(test) || displayUrl(test.url)}`,
      body,
    });
  }

  function issueChip(status) {
    const text = String(status || '—');
    const normalized = text.toLowerCase();
    const tone = normalized.includes('fail') || normalized.includes('error') || normalized.includes('missing')
      ? 'olk-badge--danger'
      : normalized.includes('warn') || normalized.includes('pending')
        ? 'olk-badge--warn'
        : 'olk-badge--info';
    return h('span', { class: `olk-badge ${tone}` }, text);
  }

  function syncSelection() {
    const filtered = filteredTests();
    for (const [key, input] of state.cardChecks) {
      input.checked = state.selected.has(key);
    }
    const allFiltered = filtered.length > 0 && filtered.every((test) => state.selected.has(keyOf(test)));
    const someFiltered = filtered.some((test) => state.selected.has(keyOf(test)));
    if (state.selectAll) {
      state.selectAll.checked = allFiltered;
      state.selectAll.indeterminate = !allFiltered && someFiltered;
      state.selectAll.disabled = filtered.length === 0;
    }
    if (state.countLabel) state.countLabel.textContent = `Đã chọn ${state.selected.size} bài`;
    if (state.runBtn) {
      state.runBtn.disabled = state.selected.size === 0;
      state.runBtn.textContent = `Chạy các bài này (${state.selected.size})`;
    }
  }

  function runSelected() {
    if (!state.alive) return;
    const ids = Array.from(state.selected);
    if (ids.length === 0) {
      toast('Chọn ít nhất một bài trước khi chạy.', 'warn');
      return;
    }
    const selected = state.tests.filter((test) => state.selected.has(keyOf(test)));
    const payload = {
      testIds: selected.map(idOf).filter(Boolean),
      urls: selected.map((test) => test.url).filter(Boolean),
    };
    if (ctx.store && typeof ctx.store.set === 'function') {
      try {
        ctx.store.set('tests.selection', payload);
        toast('Đã lưu lựa chọn cho màn hình Lượt chạy.', 'ok');
      } catch (_error) {
        toast('Màn hình Lượt chạy sẽ quản lý lựa chọn bài.', 'info');
      }
    } else {
      toast('Đã chuyển sang Lượt chạy. Màn hình Lượt chạy quản lý lựa chọn bài.', 'info');
    }
    ctx.go('runs');
  }

  function emptyLinksCard() {
    return h(
      'div',
      { class: 'olk-card screen-tests__empty-card' },
      h(
        'div',
        { class: 'olk-card__body' },
        ui.emptyState({
          title: 'Chưa có liên kết nào',
          hint: 'Dán liên kết đề vào khung phía trên rồi bấm Lưu. Mỗi dòng một liên kết; dòng bắt đầu bằng # là ghi chú.',
        }),
        h('div', { class: 'screen-tests__empty-actions' },
          h('button', { type: 'button', class: 'olk-btn olk-btn--primary', 'on:click': focusEditor }, 'Đi tới khung dán'),
        ),
        h('p', { class: 'screen-tests__hint', text: 'Tệp nguồn:' }),
        h('code', { class: 'screen-tests__path', text: state.file || FILE_NAME }),
      ),
    );
  }

  function errorCard(message, retry) {
    return h(
      'div',
      { class: 'olk-card' },
      h(
        'div',
        { class: 'olk-card__body' },
        h('p', { class: 'olk-error', role: 'alert', text: message }),
        h('button', { type: 'button', class: 'olk-btn olk-btn--ghost', 'on:click': retry }, 'Thử lại'),
      ),
    );
  }
}
