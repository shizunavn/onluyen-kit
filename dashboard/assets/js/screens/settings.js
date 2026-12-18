import { createSubmissionTargets } from '../components/submission-targets.js';

export const meta = { id: 'settings', title: 'Thiết lập', icon: '⚙' };

const FIELD_ERROR = {
  BAD_REQUEST: 'Giá trị không hợp lệ.',
  FORBIDDEN: 'Không có quyền thay đổi thiết lập.',
  NETWORK: 'Không kết nối được máy chủ cục bộ.',
};

export function mount(root, ctx) {
  const { h, skeletonRows, emptyState, confirmDialog } = ctx.components;
  const { fmtDate, fmtTime, fmtNumber } = ctx.format;
  const api = ctx.api;

  const box = h('div', { class: 'screen-settings' });
  root.append(box);
  const formHost = h('div', { class: 'screen-settings__form' });
  const geminiHost = h('div', { class: 'screen-settings__gemini' });
  const factsHost = h('div', { class: 'screen-settings__facts' });
  box.append(formHost, geminiHost, factsHost);

  let limits = {
    concurrency: [1, 8],
    prescanConcurrency: [1, 8],
    apiTimeoutSec: [5, 600],
  };
  let config = null;
  let initial = null;
  let gemini = null;
  let unmounted = false;
  let saving = false;
  let geminiSaving = false;

  const fields = {};

  formHost.append(skeletonRows(5));
  geminiHost.append(skeletonRows(4));
  factsHost.append(skeletonRows(3));

  load();

  return { unmount };

  function unmount() {
    unmounted = true;
  }

  async function load() {
    formHost.replaceChildren(skeletonRows(5));
    geminiHost.replaceChildren(skeletonRows(4));
    factsHost.replaceChildren(skeletonRows(3));
    try {
      const [configResponse, stateResponse, geminiResponse] = await Promise.all([
        api.apiGet('/api/config'),
        api.apiGet('/api/state').catch(() => null),
        api.apiGet('/api/gemini').catch(() => null),
      ]);
      if (unmounted) return;
      config = { ...(configResponse.config || {}) };
      initial = { ...config };
      gemini = geminiResponse && geminiResponse.gemini ? geminiResponse.gemini : null;
      limits = {
        concurrency: range(configResponse.limits?.concurrency, [1, 8]),
        prescanConcurrency: range(configResponse.limits?.prescanConcurrency, [1, 8]),
        apiTimeoutSec: range(configResponse.limits?.apiTimeoutSec, [5, 600]),
      };
      renderForm();
      renderGemini();
      renderFacts(stateResponse);
    } catch (error) {
      if (unmounted) return;
      const card = h(
        'div',
        { class: 'olk-card' },
        h(
          'div',
          { class: 'olk-error' },
          h('p', { class: 'olk-error__title', text: 'Không tải được thiết lập' }),
          h('p', { class: 'olk-error__hint', text: FIELD_ERROR[error.code] || error.message }),
          h(
            'button',
            { type: 'button', class: 'olk-btn olk-btn--primary', 'on:click': () => load() },
            'Thử lại',
          ),
        ),
      );
      formHost.replaceChildren(card);
      geminiHost.replaceChildren();
      factsHost.replaceChildren();
    }
  }

  function numberField(key, label, hint, min, max) {
    const input = h('input', {
      type: 'number',
      class: 'olk-input',
      id: `settings-${key}`,
      min: String(min),
      max: String(max),
      step: '1',
      value: String(config[key]),
      inputmode: 'numeric',
    });
    const error = h('p', { class: 'olk-field__error', id: `settings-${key}-error` });
    const wrap = h(
      'label',
      { class: 'olk-field screen-settings__field', for: `settings-${key}` },
      h('span', { class: 'olk-field__label', text: label }),
      input,
      h('span', { class: 'olk-field__hint', text: hint }),
      error,
    );
    fields[key] = { input, error, read: () => validateNumber(input.value, min, max) };
    input.addEventListener('input', () => {
      const result = fields[key].read();
      error.textContent = result.error || '';
      input.setAttribute('aria-invalid', result.error ? 'true' : 'false');
      refreshSaveState();
    });
    return wrap;
  }

  function switchField(key, label, hint) {
    const input = h('input', {
      type: 'checkbox',
      class: 'olk-switch__input',
      id: `settings-${key}`,
      checked: !!config[key],
    });
    const wrap = h(
      'div',
      { class: 'olk-field screen-settings__field' },
      h(
        'label',
        { class: 'olk-switch', for: `settings-${key}` },
        input,
        h('span', { class: 'olk-switch__track', 'aria-hidden': 'true' }),
        h('span', { class: 'olk-switch__label', text: label }),
      ),
      h('span', { class: 'olk-field__hint', text: hint }),
    );
    fields[key] = { input, read: () => ({ value: !!input.checked }) };
    input.addEventListener('change', () => refreshSaveState());
    return wrap;
  }

  function modeField() {
    const options = [
      ['api', 'API (nhanh nhất)'],
      ['prompt', 'Prompt (dán vào Gemini thủ công)'],
      ['ask', 'Hỏi từng bài (dừng chờ bạn)'],
    ];
    const select = h(
      'select',
      { class: 'olk-select', id: 'settings-mode' },
      options.map(([value, label]) => h('option', { value, label, selected: config.mode === value })),
    );
    fields.mode = { input: select, read: () => ({ value: select.value }) };
    select.addEventListener('change', () => refreshSaveState());
    return h(
      'label',
      { class: 'olk-field screen-settings__field', for: 'settings-mode' },
      h('span', { class: 'olk-field__label', text: 'Chế độ giải mặc định' }),
      select,
      h('span', {
        class: 'olk-field__hint',
        text: 'Bảng điều khiển luôn chạy không tương tác: chế độ “Hỏi từng bài” sẽ tự chuyển sang API khi thiếu bàn phím.',
      }),
    );
  }

  function renderForm() {
    fields.submissionTargets = createSubmissionTargets(h, 'settings-targets', config.submissionTargets, refreshSaveState);
    const saveButton = h(
      'button',
      { type: 'button', class: 'olk-btn olk-btn--primary', 'on:click': () => void save(saveButton) },
      'Lưu thiết lập',
    );
    const resetButton = h(
      'button',
      { type: 'button', class: 'olk-btn olk-btn--ghost', 'on:click': () => void reset(saveButton) },
      'Hoàn tác',
    );
    const saveNote = h('p', {
      class: 'olk-hint screen-settings__save-note',
      role: 'status',
      'aria-live': 'polite',
    });

    const card = h(
      'div',
      { class: 'olk-card screen-settings__card' },
      h('h2', { class: 'olk-card__title', text: 'Thiết lập mặc định' }),
      h('p', {
        class: 'olk-hint',
        text: 'Áp dụng cho các lượt chạy mới. Giá trị được kẹp trong giới hạn an toàn ở cả trình duyệt và máy chủ.',
      }),
      h(
        'div',
        { class: 'screen-settings__grid' },
        switchField('headless', 'Chạy ẩn trình duyệt', 'Tắt để nhìn thấy Chrome khi cần gỡ lỗi.'),
        numberField(
          'concurrency',
          'Số luồng song song',
          `Từ ${limits.concurrency[0]} đến ${limits.concurrency[1]} tài khoản cùng lúc.`,
          limits.concurrency[0],
          limits.concurrency[1],
        ),
        switchField('prescan', 'Quét trước khi làm bài', 'Đọc danh sách bài trước để tránh bấm nhầm.'),
        numberField(
          'prescanConcurrency',
          'Số luồng quét trước',
          `Từ ${limits.prescanConcurrency[0]} đến ${limits.prescanConcurrency[1]}.`,
          limits.prescanConcurrency[0],
          limits.prescanConcurrency[1],
        ),
        modeField(),
        numberField(
          'apiTimeoutSec',
          'Chờ API tối đa (giây)',
          `Từ ${limits.apiTimeoutSec[0]} đến ${limits.apiTimeoutSec[1]} giây mỗi câu.`,
          limits.apiTimeoutSec[0],
          limits.apiTimeoutSec[1],
        ),
      ),
      fields.submissionTargets.element,
      h('div', { class: 'screen-settings__bar' }, saveButton, resetButton, saveNote),
    );
    formHost.replaceChildren(card);
    fields.__save = { button: saveButton, note: saveNote };
    refreshSaveState();
  }

  function snapshot() {
    const next = {};
    for (const [key, field] of Object.entries(fields)) {
      if (key === '__save' || !field || typeof field.read !== 'function') continue;
      next[key] = field.read().value;
    }
    return next;
  }

  function firstError() {
    for (const key of Object.keys(fields)) {
      if (key === '__save' || typeof fields[key]?.read !== 'function') continue;
      const result = fields[key].read();
      if (result.error) return result.error;
    }
    return null;
  }

  function isDirty() {
    const next = snapshot();
    return Object.keys(next).some((key) => key === 'submissionTargets'
      ? JSON.stringify(next[key]) !== JSON.stringify(initial?.[key] ?? { time: null, score: null })
      : next[key] !== initial?.[key]);
  }

  function refreshSaveState() {
    const save = fields.__save;
    if (!save) return;
    const error = firstError();
    save.button.disabled = saving || !!error || !isDirty();
    save.note.textContent = saving
      ? 'Đang lưu…'
      : error || (isDirty() ? 'Có thay đổi chưa lưu.' : '');
  }

  async function save(button) {
    const error = firstError();
    if (error) {
      ctx.toast(error, 'danger');
      return;
    }
    saving = true;
    button.disabled = true;
    refreshSaveState();
    try {
      const response = await api.apiPut('/api/config', { config: snapshot() });
      config = { ...(response.config || config) };
      initial = { ...config };
      saving = false;
      const warnings = Array.isArray(response.warnings) ? response.warnings : [];
      ctx.toast(warnings.length ? warnings.join(' ') : 'Đã lưu thiết lập.', warnings.length ? 'warn' : 'ok');
      renderForm();
      const stateResponse = await api.apiGet('/api/state').catch(() => null);
      renderFacts(stateResponse);
    } catch (caught) {
      saving = false;
      ctx.toast(FIELD_ERROR[caught.code] || caught.message, 'danger');
      refreshSaveState();
    }
  }

  async function reset(button) {
    if (isDirty() && !(await confirmDialog({
      title: 'Hoàn tác thay đổi?',
      message: 'Các giá trị chưa lưu sẽ quay về lần đọc gần nhất từ config.json.',
      confirmLabel: 'Hoàn tác',
    }))) {
      return;
    }
    config = { ...initial };
    renderForm();
    button.blur();
  }

  async function saveGeminiPatch(patch, successMessage) {
    if (geminiSaving || unmounted) return null;
    geminiSaving = true;
    renderGemini();
    try {
      const response = await api.apiPut('/api/gemini', patch);
      if (unmounted) return null;
      gemini = response && response.gemini ? response.gemini : gemini;
      if (config && gemini) config.geminiKeyCount = gemini.totalKeyCount ?? config.geminiKeyCount;
      geminiSaving = false;
      renderGemini();
      const stateResponse = await api.apiGet('/api/state').catch(() => null);
      if (!unmounted && stateResponse) renderFacts(stateResponse);
      ctx.toast(successMessage, 'ok');
      return gemini;
    } catch (error) {
      if (unmounted) return null;
      geminiSaving = false;
      renderGemini();
      ctx.toast(FIELD_ERROR[error.code] || error.message, 'danger');
      return null;
    }
  }

  function renderGemini() {
    if (!gemini) {
      geminiHost.replaceChildren();
      return;
    }

    const summaryChips = h(
      'div',
      { class: 'olk-toolbar' },
      h('span', { class: 'olk-chip', text: `Tổng khoá: ${fmtNumber(gemini.totalKeyCount || 0)}` }),
      h('span', { class: 'olk-chip', text: `Config cục bộ: ${fmtNumber(gemini.localKeyCount || 0)}` }),
      h('span', { class: 'olk-chip', text: `File ngoài: ${fmtNumber(gemini.externalKeyCount || 0)}` }),
      gemini.envKeyCount ? h('span', { class: 'olk-chip', text: `Biến môi trường: ${fmtNumber(gemini.envKeyCount)}` }) : null,
    );

    const maskedKeys = Array.isArray(gemini.maskedLocalKeys) ? gemini.maskedLocalKeys : [];
    const keyItems = maskedKeys.length
      ? h(
          'ul',
          { class: 'screen-settings__key-list' },
          maskedKeys.map((item) =>
            h(
              'li',
              { class: 'screen-settings__key-item' },
              h('span', { class: 'olk-mono', text: `#${item.index + 1} · ${item.masked}` }),
              h(
                'button',
                {
                  type: 'button',
                  class: 'olk-btn olk-btn--danger',
                  disabled: geminiSaving,
                  'on:click': () => void saveGeminiPatch({ removeKeyIndex: item.index }, 'Đã xoá khoá Gemini khỏi config.json.'),
                },
                'Xoá',
              ),
            ),
          ),
        )
      : h('p', { class: 'olk-hint', text: 'Chưa có khoá Gemini nào lưu trực tiếp trong config.json.' });

    const keysInput = h('textarea', {
      class: 'olk-input screen-settings__textarea',
      id: 'settings-gemini-keys',
      rows: '3',
      autocomplete: 'off',
      spellcheck: 'false',
      placeholder: 'Mỗi dòng một Gemini API key (ví dụ AIza...)',
    });
    const addKeysBtn = h(
      'button',
      {
        type: 'button',
        class: 'olk-btn olk-btn--primary',
        disabled: geminiSaving,
        'on:click': async () => {
          const rawKeys = keysInput.value.split(/[\r\n,;]+/).map((s) => s.trim()).filter(Boolean);
          if (!rawKeys.length) {
            ctx.toast('Hãy dán ít nhất một khoá API để thêm.', 'warn');
            return;
          }
          const updated = await saveGeminiPatch({ addKeys: rawKeys }, `Đã thêm ${rawKeys.length} khoá vào config.json.`);
          if (updated) keysInput.value = '';
        },
      },
      'Thêm khoá',
    );

    const modelValues = gemini.models || {};
    const modelSlots = [
      ['primary', 'Model chính (primary)', 'gemini-2.5-flash'],
      ['fallback1', 'Dự phòng 1 (fallback1)', 'gemini-2.5-pro'],
      ['fallback2', 'Dự phòng 2 (fallback2)', 'gemini-2.0-flash'],
      ['smart', 'Model nâng cao (smart)', 'gemini-2.5-pro'],
      ['pro', 'Model Pro (pro)', 'gemini-2.5-pro'],
    ];
    const modelInputs = {};
    const modelFieldsEl = h(
      'div',
      { class: 'screen-settings__grid' },
      modelSlots.map(([slot, label, placeholder]) => {
        const input = h('input', {
          type: 'text',
          class: 'olk-input',
          id: `settings-model-${slot}`,
          value: modelValues[slot] || '',
          placeholder,
          autocomplete: 'off',
          spellcheck: 'false',
        });
        modelInputs[slot] = input;
        return h(
          'label',
          { class: 'olk-field screen-settings__field', for: `settings-model-${slot}` },
          h('span', { class: 'olk-field__label', text: label }),
          input,
        );
      }),
    );
    const saveModelsBtn = h(
      'button',
      {
        type: 'button',
        class: 'olk-btn olk-btn--ghost',
        disabled: geminiSaving,
        'on:click': () => {
          const models = {};
          for (const [slot] of modelSlots) models[slot] = modelInputs[slot].value.trim();
          void saveGeminiPatch({ models }, 'Đã lưu cấu hình model Gemini.');
        },
      },
      'Lưu model',
    );

    const pathStatuses = Array.isArray(gemini.configPathStatus) ? gemini.configPathStatus : [];
    const pathInput = h('textarea', {
      class: 'olk-input screen-settings__textarea',
      id: 'settings-gemini-paths',
      rows: '3',
      autocomplete: 'off',
      spellcheck: 'false',
      placeholder: 'Mỗi dòng một đường dẫn file config JSON ngoài (gemini-config.path)',
    });
    pathInput.value = (Array.isArray(gemini.configPaths) ? gemini.configPaths : []).join('\n');

    const savePathsBtn = h(
      'button',
      {
        type: 'button',
        class: 'olk-btn olk-btn--ghost',
        disabled: geminiSaving,
        'on:click': () => {
          const configPaths = pathInput.value.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
          void saveGeminiPatch({ configPaths }, 'Đã lưu danh sách file config ngoài (gemini-config.path).');
        },
      },
      'Lưu đường dẫn',
    );

    const card = h(
      'div',
      { class: 'olk-card screen-settings__card' },
      h('h2', { class: 'olk-card__title', text: 'Cài đặt Gemini API' }),
      h('p', {
        class: 'olk-hint',
        text: 'Quản lý khoá API, thứ tự model ưu tiên và file cấu hình ngoài. Khoá chỉ hiển thị dạng che bớt, không gửi ra ngoài.',
      }),
      summaryChips,
      Array.isArray(gemini.effectiveModels) && gemini.effectiveModels.length
        ? h('p', {
            class: 'olk-field__hint',
            text: `Thứ tự model đang nạp: ${gemini.effectiveModels.join(' → ')}`,
          })
        : null,
      h(
        'div',
        { class: 'screen-settings__subsection' },
        h('h3', { class: 'screen-settings__subhead', text: 'Khoá API cục bộ (config.json)' }),
        keyItems,
        h(
          'label',
          { class: 'olk-field', for: 'settings-gemini-keys' },
          h('span', { class: 'olk-field__label', text: 'Thêm khoá mới (mỗi dòng 1 khoá)' }),
          keysInput,
        ),
        h('div', { class: 'olk-toolbar' }, addKeysBtn),
      ),
      h(
        'div',
        { class: 'screen-settings__subsection' },
        h('h3', { class: 'screen-settings__subhead', text: 'Model ưu tiên (chỉ nhập tên bắt đầu bằng gemini-)' }),
        modelFieldsEl,
        h('div', { class: 'olk-toolbar' }, saveModelsBtn),
      ),
      h(
        'div',
        { class: 'screen-settings__subsection' },
        h('h3', { class: 'screen-settings__subhead', text: 'File config ngoài (gemini-config.path)' }),
        pathStatuses.length
          ? h(
              'ul',
              { class: 'screen-settings__path-list' },
              pathStatuses.map((item) =>
                h(
                  'li',
                  { class: 'screen-settings__path-item' },
                  h('span', { class: 'olk-mono', text: item.path }),
                  h(
                    'span',
                    { class: `olk-chip ${item.exists ? '' : 'olk-chip--warn'}`.trim() },
                    item.exists ? `Tồn tại · ${fmtNumber(item.keyCount)} khoá` : 'Không tìm thấy',
                  ),
                ),
              ),
            )
          : h('p', { class: 'olk-hint', text: 'Chưa khai báo file config ngoài nào trong gemini-config.path.' }),
        h(
          'label',
          { class: 'olk-field', for: 'settings-gemini-paths' },
          h('span', { class: 'olk-field__label', text: 'Đường dẫn các file config ngoài' }),
          pathInput,
        ),
        h('div', { class: 'olk-toolbar' }, savePathsBtn),
      ),
    );
    geminiHost.replaceChildren(card);
  }

  function renderFacts(state) {
    const vault = state?.vault || null;
    const cache = state?.cache || {};
    const info = state?.links || null;

    const facts = h(
      'div',
      { class: 'olk-card screen-settings__card' },
      h('h2', { class: 'olk-card__title', text: 'Dữ liệu trên máy' }),
      h(
        'dl',
        { class: 'screen-settings__facts-list' },
        fact('Khóa Gemini', `${fmtNumber(config?.geminiKeyCount || 0)} khóa — chỉ hiển thị số lượng, giá trị không rời khỏi máy.`),
        fact(
          'Kho tài khoản',
          vault
            ? vault.exists
              ? `${fmtNumber(vault.accountCount)} tài khoản (${vault.enabledCount ?? 0} đang bật) · bảo vệ: ${vault.keyProtection || 'không rõ'}`
              : 'Chưa có vault/accounts.enc.json.'
            : 'Không đọc được trạng thái kho tài khoản.',
        ),
        fact('Danh sách bài', info ? `${info.file} · ${fmtNumber(info.count)} link` : '—'),
        fact(
          'Bộ nhớ đệm',
          `${fmtNumber(cache.testCount || 0)} bài đã lưu đáp án · ${fmtNumber(cache.promptCount || 0)} tệp prompt`,
        ),
        fact('Tệp thiết lập', 'config.json (không commit) — khoá API không bao giờ hiện ở đây.'),
      ),
    );

    const clearButton = h(
      'button',
      {
        type: 'button',
        class: 'olk-btn olk-btn--danger',
        'on:click': () => void clearCache(clearButton),
      },
      'Xoá bộ nhớ đệm',
    );

    facts.append(
      h('p', {
        class: 'olk-hint',
        text: 'Xoá bộ nhớ đệm sẽ xoá đáp án đã lưu (cache/tests), prompt đã xuất (cache/prompts) và báo cáo đối chiếu. Không xoá tài khoản, log hay thiết lập. Lượt chạy sau sẽ phải quét lại từ đầu.',
      }),
      h('div', { class: 'screen-settings__bar' }, clearButton),
    );

    factsHost.replaceChildren(facts);
    if (!vault || !vault.exists) {
      factsHost.append(
        emptyState({
          title: 'Kho tài khoản chưa sẵn sàng',
          hint: 'Thêm tài khoản ở màn Tài khoản, hoặc bằng CLI: node cli/accounts.js add',
          action: { label: 'Mở màn Tài khoản', onClick: () => ctx.go('accounts') },
        }),
      );
    }
  }

  function fact(label, value) {
    return h(
      'div',
      { class: 'screen-settings__fact' },
      h('dt', { text: label }),
      h('dd', { text: value }),
    );
  }

  async function clearCache(button) {
    const ok = await confirmDialog({
      title: 'Xoá bộ nhớ đệm?',
      message:
        'Đáp án đã lưu trong cache/tests, prompt trong cache/prompts và báo cáo đối chiếu sẽ bị xoá vĩnh viễn. Nhập “XOA” để xác nhận.',
      confirmLabel: 'Xoá',
      danger: true,
      requireText: 'XOA',
    });
    if (!ok) return;
    button.disabled = true;
    try {
      const response = await api.apiPost('/api/cache/clear', { confirm: 'XOA' });
      const removed = response.removed || {};
      ctx.toast(
        `Đã xoá ${fmtNumber(removed.tests || 0)} tệp đáp án, ${fmtNumber(removed.prompts || 0)} prompt, ${fmtNumber(removed.temp || 0)} tệp tạm.`,
        'ok',
      );
      const stateResponse = await api.apiGet('/api/state').catch(() => null);
      renderFacts(stateResponse);
    } catch (error) {
      ctx.toast(error.message, 'danger');
    } finally {
      button.disabled = false;
    }
  }
}

function range(value, fallback) {
  if (Array.isArray(value) && value.length === 2) return [Number(value[0]), Number(value[1])];
  if (value && Number.isFinite(Number(value.min)) && Number.isFinite(Number(value.max))) {
    return [Number(value.min), Number(value.max)];
  }
  return fallback;
}

function validateNumber(raw, min, max) {  const text = String(raw ?? '').trim();
  if (text === '') return { value: min, error: 'Không được để trống.' };
  if (!/^\d+$/.test(text)) return { value: min, error: 'Chỉ nhận số nguyên.' };
  const value = Number(text);
  if (value < min || value > max) return { value, error: `Phải trong khoảng ${min}–${max}.` };
  return { value };
}
