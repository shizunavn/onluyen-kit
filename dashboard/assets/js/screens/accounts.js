import { h } from '../components/dom.js';

export const meta = { id: 'accounts', title: 'Tài khoản', icon: '◉' };

const KEY_PROTECTION_LABEL = {
  dpapi: 'DPAPI (Windows)',
  scrypt: 'scrypt (mật khẩu)',
  keyfile: 'keyfile',
};

const CLI_ADD = 'node cli/accounts.js add';

export function mount(root, ctx) {
  const ui = ctx.components;
  const { apiGet, apiPost, apiPatch, apiDelete } = ctx.api;
  const { format, toast } = ctx;

  const state = {
    alive: true,
    loading: true,
    error: null,
    accounts: [],
    vault: ctx.state && ctx.state.vault ? ctx.state.vault : null,
    selected: new Set(),
    verifying: null,
    pollTimer: null,
    tickTimer: null,
    pollFailures: 0,
    saving: false,
    importing: false,
    hasFocusedEmpty: false,
    renderedLogKey: null,
    rowChecks: new Map(),
    selectAll: null,
    selectedLabel: null,
    startBtn: null,
    elapsedEl: null,
    usernameInput: null,
    passwordInput: null,
  };

  const wrap = h('div', { class: 'screen-accounts' });
  const summaryHost = h('div', {
    class: 'screen-accounts__summary',
    role: 'group',
    'aria-label': 'Tổng quan kho tài khoản',
  });
  const bannerHost = h('div', { class: 'screen-accounts__banners' });
  const tableHost = h('div', { class: 'screen-accounts__table-host' });
  const formCard = buildAddForm();
  const importCard = buildImportForm();
  const verifySection = buildVerifySection();

  wrap.append(
    summaryHost,
    bannerHost,
    tableHost,
    h('div', { class: 'screen-accounts__forms' }, formCard.el, importCard.el),
    verifySection.el,
  );
  root.append(wrap);

  load();

  return {
    unmount() {
      state.alive = false;
      stopPolling();
      stopTicker();
    },
  };

  function errorMessage(error) {
    if (error && typeof error.message === 'string' && error.message) return error.message;
    return 'Đã xảy ra lỗi không xác định.';
  }

  function aliasOf(account) {
    return String(account.label || account.alias || account.id || account.username || 'tài khoản');
  }

  function selectorOf(account) {
    return String(account.id || account.username || account.alias || '');
  }

  function isRunning() {
    return !!(state.verifying && state.verifying.running);
  }

  function maskUsername(value) {
    const text = String(value == null ? '' : value);
    if (!text) return '—';
    return `••••${text.slice(-2)}`;
  }

  function truncate(value, max) {
    const text = String(value == null ? '' : value);
    if (text.length <= max) return text;
    return `${text.slice(0, Math.max(1, max - 1))}…`;
  }

  function scoreOf(account) {
    const candidates = [
      account.lastScore,
      account.score,
      account.lastResultScore,
      account.lastResult && account.lastResult.score,
    ];
    for (const value of candidates) {
      if (value === null || value === undefined || value === '') continue;
      const number = Number(value);
      if (Number.isFinite(number)) return number;
    }
    return null;
  }

  async function load(options = {}) {
    const silent = options.silent === true;
    if (!silent) {
      state.loading = true;
      renderTable();
    }
    const [accountsResult, stateResult] = await Promise.allSettled([
      apiGet('/api/accounts'),
      apiGet('/api/state'),
    ]);
    if (stateResult.status === 'fulfilled' && stateResult.value && stateResult.value.vault) {
      state.vault = stateResult.value.vault;
    }
    if (accountsResult.status === 'fulfilled') {
      const payload = accountsResult.value;
      state.accounts = Array.isArray(payload && payload.accounts) ? payload.accounts : [];
      state.error = null;
      pruneSelection();
    } else {
      state.accounts = [];
      state.error = accountsResult.reason;
    }
    state.loading = false;
    renderSummary();
    renderBanner();
    renderTable();
    if (!state.error && state.accounts.length === 0 && !state.hasFocusedEmpty) {
      state.hasFocusedEmpty = true;
      focusAdd();
    }
    if (!options.skipVerify) await loadVerifySnapshot();
  }

  function pruneSelection() {
    const available = new Set(state.accounts.map(selectorOf));
    for (const id of Array.from(state.selected)) {
      if (!available.has(id)) state.selected.delete(id);
    }
  }

  function renderSummary() {
    const failed = !!state.error;
    const total = failed ? '—' : String(state.accounts.length);
    const enabled = failed ? '—' : String(state.accounts.filter((account) => account.enabled).length);
    const vault = state.vault || {};
    const vaultState = vault.exists ? 'Đã tạo' : 'Chưa tạo';
    const keyLabel = vault.exists
      ? KEY_PROTECTION_LABEL[vault.keyProtection] || (vault.keyProtection ? String(vault.keyProtection) : 'Không đọc được')
      : 'Chưa có khóa';

    summaryHost.replaceChildren(
      kpi('Tổng tài khoản', total, 'Số bản ghi trong kho'),
      kpi('Đang bật', enabled, 'Chỉ tài khoản đang bật mới được dùng khi chạy'),
      kpi('Kho tài khoản', vaultState, vault.exists ? 'vault/accounts.enc.json' : 'Chưa có tệp kho'),
      kpi('Bảo vệ khóa', keyLabel, 'Cách khóa được bọc trên máy này'),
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

  function renderBanner() {
    bannerHost.replaceChildren();
    const vault = state.vault || {};
    if (state.error && vault.exists) {
      bannerHost.append(
        h(
          'div',
          { class: 'screen-accounts__banner', role: 'alert' },
          h(
            'div',
            { class: 'screen-accounts__banner-text' },
            h('strong', { text: 'Không đọc được kho tài khoản.' }),
            h('p', {
              text:
                `${errorMessage(state.error)} Kho có thể được mã hóa bằng DPAPI của Windows: ` +
                'hãy chạy bảng điều khiển trong đúng phiên đăng nhập Windows đã tạo kho, ' +
                'hoặc đặt ONLUYEN_VAULT_PASSWORD nếu kho dùng scrypt.',
            }),
          ),
          retryButton('Thử lại', load),
        ),
      );
      return;
    }
    if (!state.error && vault.exists && !vault.keyProtection) {
      bannerHost.append(
        h(
          'div',
          { class: 'screen-accounts__banner screen-accounts__banner--soft', role: 'status' },
          h(
            'div',
            { class: 'screen-accounts__banner-text' },
            h('strong', { text: 'Chưa xác định được cách bảo vệ khóa.' }),
            h('p', {
              text:
                'Kho đọc được nhưng không rõ khóa được bọc bằng DPAPI, scrypt hay keyfile. ' +
                'Kiểm tra biến môi trường ONLUYEN_VAULT_PASSWORD hoặc tệp khóa trước khi tin kho này.',
            }),
          ),
          retryButton('Thử lại', load),
        ),
      );
    }
  }

  function retryButton(label, onClick) {
    return h(
      'button',
      { type: 'button', class: 'olk-btn olk-btn--ghost screen-accounts__retry', 'on:click': onClick },
      label,
    );
  }

  function renderTable() {
    state.rowChecks = new Map();
    state.selectAll = null;
    state.selectedLabel = null;
    state.startBtn = null;
    tableHost.replaceChildren();

    if (state.loading) {
      tableHost.append(ui.skeletonRows(4));
      return;
    }
    if (state.error) {
      tableHost.append(
        h(
          'div',
          { class: 'olk-card' },
          h(
            'div',
            { class: 'olk-card__body' },
            h('p', { class: 'olk-error', role: 'alert', text: `Không tải được danh sách tài khoản: ${errorMessage(state.error)}` }),
            h('p', {
              class: 'screen-accounts__hint',
              text: 'Kho vẫn nằm trên máy. Sửa nguyên nhân đọc kho rồi thử lại; thao tác thêm/sửa sẽ không hoạt động khi kho chưa đọc được.',
            }),
            retryButton('Thử lại', load),
          ),
        ),
      );
      return;
    }
    if (state.accounts.length === 0) {
      tableHost.append(buildEmptyVault());
      return;
    }

    const card = h('section', { class: 'olk-card screen-accounts__list' });
    const head = h(
      'div',
      { class: 'olk-card__head screen-accounts__list-head' },
      h(
        'div',
        { class: 'screen-accounts__list-title' },
        h('h2', { class: 'olk-card__title', text: 'Tài khoản trong kho' }),
        h('span', {
          class: 'screen-accounts__count',
          text: `${state.accounts.length} tài khoản · ${state.accounts.filter((a) => a.enabled).length} đang bật`,
        }),
      ),
      h(
        'div',
        { class: 'screen-accounts__list-actions' },
        h(
          'button',
          { type: 'button', class: 'olk-btn olk-btn--ghost', 'on:click': () => load({ silent: true, skipVerify: true }) },
          'Tải lại',
        ),
        verifyButtonElement(),
      ),
    );

    const body = h('div', { class: 'olk-card__body screen-accounts__list-body' });
    const selectedLabel = h('span', { class: 'screen-accounts__selected', text: 'Đã chọn 0 tài khoản' });
    state.selectedLabel = selectedLabel;

    const selectAll = checkbox(selectAllHandler, 'Chọn tất cả tài khoản');
    state.selectAll = selectAll;
    const toolbar = h(
      'div',
      { class: 'screen-accounts__toolbar' },
      h(
        'label',
        { class: 'screen-accounts__select-all' },
        selectAll,
        h('span', { text: 'Chọn tất cả' }),
      ),
      selectedLabel,
      h('span', {
        class: 'screen-accounts__hint',
        text: 'Kiểm tra mở Chrome headless và có thể mất khoảng một phút.',
      }),
    );

    const tableWrap = h('div', { class: 'olk-table-wrap' });
    const table = h('table', { class: 'olk-table screen-accounts__table' });
    const thead = h(
      'thead',
      null,
      h(
        'tr',
        null,
        h('th', { scope: 'col', class: 'screen-accounts__check-col' }, h('span', { class: 'olk-sr-only', text: 'Chọn' })),
        h('th', { scope: 'col', text: 'Alias' }),
        h('th', { scope: 'col', text: 'Tên đăng nhập' }),
        h('th', { scope: 'col', text: 'Bật' }),
        h('th', { scope: 'col', text: 'Đăng nhập cuối' }),
        h('th', { scope: 'col', text: 'Điểm lần cuối' }),
        h('th', { scope: 'col', text: 'Thao tác' }),
      ),
    );
    const tbody = h('tbody');
    for (const account of state.accounts) {
      tbody.append(buildRow(account));
    }
    table.append(h('caption', { class: 'olk-sr-only', text: 'Danh sách tài khoản trong kho, gồm trạng thái bật và lần đăng nhập cuối.' }), thead, tbody);
    tableWrap.append(table);
    body.append(toolbar, tableWrap);
    card.append(head, body);
    tableHost.append(card);
    syncSelection();
  }

  function checkbox(onChange, label) {
    const input = h('input', {
      type: 'checkbox',
      class: 'screen-accounts__check',
      'aria-label': label,
    });
    input.addEventListener('change', () => onChange(input));
    return input;
  }

  function selectAllHandler(input) {
    const ids = state.accounts.map(selectorOf);
    if (input.checked) {
      for (const id of ids) state.selected.add(id);
    } else {
      for (const id of ids) state.selected.delete(id);
    }
    syncSelection();
  }

  function verifyButtonElement() {
    const button = h(
      'button',
      {
        type: 'button',
        class: 'olk-btn olk-btn--primary',
        'on:click': () => startVerify(Array.from(state.selected)),
      },
      'Kiểm tra đã chọn (0)',
    );
    state.startBtn = button;
    return button;
  }

  function buildRow(account) {
    const selector = selectorOf(account);
    const alias = aliasOf(account);
    const note = String(account.note || '').trim();
    const rowCheck = checkbox(
      (input) => {
        if (input.checked) state.selected.add(selector);
        else state.selected.delete(selector);
        syncSelection();
      },
      `Chọn ${alias}`,
    );
    rowCheck.checked = state.selected.has(selector);
    state.rowChecks.set(selector, rowCheck);

    const switchButton = h('button', {
      type: 'button',
      role: 'switch',
      class: 'screen-accounts__switch',
      'aria-checked': account.enabled ? 'true' : 'false',
      'aria-label': `Bật hoặc tắt ${alias}`,
      'on:click': () => toggleEnabled(account, switchButton),
    });
    paintSwitch(switchButton, !!account.enabled);

    const score = scoreOf(account);
    const scoreAt = account.lastScoreAt || account.lastResultAt || null;

    return h(
      'tr',
      { class: 'screen-accounts__row' },
      h('td', { class: 'screen-accounts__check-col', 'data-label': '' }, rowCheck),
      h(
        'td',
        { 'data-label': 'Alias' },
        h('div', { class: 'screen-accounts__alias' },
          h('span', { class: 'screen-accounts__alias-name', title: alias, text: truncate(alias, 32) }),
          note ? h('span', { class: 'screen-accounts__note', title: note, text: truncate(note, 48) }) : null,
        ),
      ),
      h(
        'td',
        { 'data-label': 'Tên đăng nhập' },
        h('span', {
          class: 'screen-accounts__username olk-mono',
          title: 'Đã ẩn, chỉ hiện 2 ký tự cuối',
          text: maskUsername(account.username),
        }),
      ),
      h('td', { 'data-label': 'Bật' }, switchButton),
      h('td', { 'data-label': 'Đăng nhập cuối' }, lastLoginCell(account)),
      h(
        'td',
        { 'data-label': 'Điểm lần cuối' },
        h(
          'div',
          { class: 'screen-accounts__score-cell' },
          h('span', {
            class: 'screen-accounts__score',
            text: score === null ? '—' : format.fmtNumber(score, 1),
            title: score === null ? 'Kho tài khoản chưa lưu điểm lần cuối.' : 'Điểm của lần chạy gần nhất.',
          }),
          score !== null && scoreAt
            ? h('span', { class: 'screen-accounts__when', text: format.fmtDateTime(scoreAt) })
            : null,
        ),
      ),
      h(
        'td',
        { 'data-label': 'Thao tác' },
        h(
          'div',
          { class: 'screen-accounts__row-actions' },
          h(
            'button',
            {
              type: 'button',
              class: 'olk-btn olk-btn--ghost',
              'aria-label': `Kiểm tra đăng nhập ${alias}`,
              'on:click': () => startVerify([selector]),
            },
            'Kiểm tra',
          ),
          h(
            'button',
            {
              type: 'button',
              class: 'olk-btn olk-btn--danger',
              'aria-label': `Xóa ${alias}`,
              'on:click': () => removeAccount(account),
            },
            'Xóa',
          ),
        ),
      ),
    );
  }

  function paintSwitch(button, enabled) {
    button.setAttribute('aria-checked', enabled ? 'true' : 'false');
    button.classList.toggle('screen-accounts__switch--on', enabled);
  }

  function lastLoginCell(account) {
    const at = account.lastLoginAt || account.lastVerifiedAt || null;
    const explicit = typeof account.lastLoginOk === 'boolean' ? account.lastLoginOk : null;
    const chipClass = explicit === true
      ? 'olk-chip screen-accounts__chip--ok'
      : explicit === false
        ? 'olk-chip screen-accounts__chip--danger'
        : 'olk-chip';
    const dotClass = explicit === true
      ? 'olk-chip__dot olk-chip__dot--ok'
      : explicit === false
        ? 'olk-chip__dot olk-chip__dot--danger'
        : 'olk-chip__dot';
    const label = explicit === true ? 'Đăng nhập OK' : explicit === false ? 'Đăng nhập lỗi' : at ? 'Đã kiểm tra' : 'Chưa kiểm tra';
    return h(
      'div',
      { class: 'screen-accounts__status' },
      h('span', { class: chipClass }, h('span', { class: dotClass }), h('span', { text: label })),
      at ? h('span', { class: 'screen-accounts__when', text: format.fmtDateTime(at) }) : null,
      explicit === false && account.lastError
        ? h('span', {
            class: 'screen-accounts__err',
            title: String(account.lastError),
            text: truncate(String(account.lastError), 56),
          })
        : null,
    );
  }

  function syncSelection() {
    const total = state.accounts.length;
    const count = state.selected.size;
    if (state.selectedLabel) {
      state.selectedLabel.textContent = `Đã chọn ${count}/${total} tài khoản`;
    }
    if (state.startBtn) {
      state.startBtn.disabled = count === 0 || isRunning();
      state.startBtn.textContent = `Kiểm tra đã chọn (${count})`;
    }
    if (state.selectAll) {
      state.selectAll.checked = total > 0 && count === total;
      state.selectAll.indeterminate = count > 0 && count < total;
    }
    for (const [id, input] of state.rowChecks) {
      input.checked = state.selected.has(id);
    }
    if (isRunning() && state.startBtn) state.startBtn.disabled = true;
  }

  function buildEmptyVault() {
    const exists = !!(state.vault && state.vault.exists);
    const title = exists ? 'Kho tài khoản đang trống' : 'Chưa có kho tài khoản';
    const hint = exists
      ? 'Thêm tài khoản đầu tiên ở biểu mẫu bên dưới. Mật khẩu chỉ được gửi tới máy chủ cục bộ và không hiển thị lại.'
      : 'Bảng điều khiển chưa thấy vault/accounts.enc.json. Thêm tài khoản đầu tiên ở biểu mẫu bên dưới để tạo kho trên máy này.';
    return h(
      'div',
      { class: 'olk-card screen-accounts__empty-card' },
      h(
        'div',
        { class: 'olk-card__body' },
        ui.emptyState({
          title,
          hint,
        }),
        h(
          'button',
          { type: 'button', class: 'olk-btn olk-btn--primary screen-accounts__empty-action', 'on:click': focusAdd },
          'Đi tới biểu mẫu thêm',
        ),
        h('p', { class: 'screen-accounts__cli-hint', text: 'Hoặc thêm bằng CLI:' }),
        h('code', { class: 'screen-accounts__cli', text: CLI_ADD }),
        h('p', { class: 'screen-accounts__hint', text: 'Kho được lưu tại vault/accounts.enc.json trên máy này.' }),
      ),
    );
  }

  function focusAdd() {
    if (state.usernameInput && state.usernameInput.isConnected) {
      state.usernameInput.focus();
    }
  }

  function buildAddForm() {
    const usernameInput = h('input', {
      type: 'text',
      id: 'account-new-username',
      class: 'olk-input',
      autocomplete: 'username',
      inputmode: 'email',
      spellcheck: 'false',
      'aria-describedby': 'account-new-username-hint',
    });
    const passwordInput = h('input', {
      type: 'password',
      id: 'account-new-password',
      class: 'olk-input',
      autocomplete: 'new-password',
      spellcheck: 'false',
      'aria-describedby': 'account-new-password-hint',
    });
    const aliasInput = h('input', {
      type: 'text',
      id: 'account-new-alias',
      class: 'olk-input',
      autocomplete: 'off',
      spellcheck: 'false',
      'aria-describedby': 'account-new-alias-hint',
    });
    const noteInput = h('input', {
      type: 'text',
      id: 'account-new-note',
      class: 'olk-input',
      autocomplete: 'off',
    });
    const usernameHint = h('span', {
      class: 'olk-field__hint',
      id: 'account-new-username-hint',
      text: 'Email dùng để đăng nhập Onluyen.',
    });
    const passwordHint = h('span', {
      class: 'olk-field__hint',
      id: 'account-new-password-hint',
      text: 'Tối thiểu 6 ký tự. Không hiển thị lại sau khi lưu.',
    });
    const aliasHint = h('span', {
      class: 'olk-field__hint',
      id: 'account-new-alias-hint',
      text: 'Tên ngắn để chọn khi chạy. Để trống sẽ tự sinh từ email.',
    });
    const formError = h('p', { class: 'screen-accounts__form-error', role: 'alert' });
    const submit = h('button', { type: 'submit', class: 'olk-btn olk-btn--primary' }, 'Thêm tài khoản');

    state.usernameInput = usernameInput;
    state.passwordInput = passwordInput;

    usernameInput.addEventListener('input', () => clearFieldError(usernameInput, usernameHint, 'Email dùng để đăng nhập Onluyen.'));
    passwordInput.addEventListener('input', () => clearFieldError(passwordInput, passwordHint, 'Tối thiểu 6 ký tự. Không hiển thị lại sau khi lưu.'));

    const form = h(
      'form',
      { class: 'screen-accounts__form', novalidate: true },
      h(
        'div',
        { class: 'screen-accounts__form-grid' },
        h('label', { class: 'olk-field', for: 'account-new-username' },
          h('span', { class: 'olk-field__label', text: 'Tên đăng nhập' }),
          usernameInput,
          usernameHint,
        ),
        h('label', { class: 'olk-field', for: 'account-new-password' },
          h('span', { class: 'olk-field__label', text: 'Mật khẩu' }),
          passwordInput,
          passwordHint,
        ),
        h('label', { class: 'olk-field', for: 'account-new-alias' },
          h('span', { class: 'olk-field__label', text: 'Alias (không bắt buộc)' }),
          aliasInput,
          aliasHint,
        ),
        h('label', { class: 'olk-field', for: 'account-new-note' },
          h('span', { class: 'olk-field__label', text: 'Ghi chú (không bắt buộc)' }),
          noteInput,
        ),
      ),
      formError,
      h(
        'div',
        { class: 'screen-accounts__form-actions' },
        submit,
        h('span', { class: 'screen-accounts__hint', text: 'Mật khẩu chỉ đi tới 127.0.0.1, không gửi ra Internet.' }),
      ),
    );

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (state.saving) return;
      const username = usernameInput.value.trim();
      const password = passwordInput.value;
      const alias = aliasInput.value.trim();
      const note = noteInput.value.trim();
      let firstInvalid = null;

      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(username)) {
        setFieldError(usernameInput, usernameHint, 'Nhập tên đăng nhập dạng email, ví dụ ten@example.com.');
        firstInvalid = firstInvalid || usernameInput;
      }
      if (password.length < 6) {
        setFieldError(passwordInput, passwordHint, 'Mật khẩu phải có ít nhất 6 ký tự.');
        firstInvalid = firstInvalid || passwordInput;
      }
      formError.textContent = firstInvalid ? 'Kiểm tra lại các trường được đánh dấu.' : '';
      if (firstInvalid) {
        firstInvalid.focus();
        return;
      }

      state.saving = true;
      submit.disabled = true;
      submit.textContent = 'Đang lưu…';
      try {
        const payload = { username, password };
        if (alias) payload.alias = alias;
        if (note) payload.note = note;
        const data = await apiPost('/api/accounts', payload);
        const savedAlias = (data && data.account && (data.account.label || data.account.alias)) || alias || username;
        passwordInput.value = '';
        usernameInput.value = '';
        aliasInput.value = '';
        noteInput.value = '';
        formError.textContent = '';
        toast(`Đã thêm tài khoản ${savedAlias}.`, 'ok');
        await load({ silent: true, skipVerify: true });
        focusAdd();
      } catch (error) {
        formError.textContent = `Không thêm được tài khoản: ${errorMessage(error)}`;
        toast('Không thêm được tài khoản.', 'danger');
      } finally {
        state.saving = false;
        submit.disabled = false;
        submit.textContent = 'Thêm tài khoản';
      }
    });

    return {
      el: h(
        'section',
        { class: 'olk-card screen-accounts__add' },
        h('div', { class: 'olk-card__head' }, h('h2', { class: 'olk-card__title', text: 'Thêm tài khoản' })),
        h('div', { class: 'olk-card__body' }, form),
      ),
    };
  }

  function setFieldError(input, hint, message) {
    input.setAttribute('aria-invalid', 'true');
    hint.classList.add('screen-accounts__field-error');
    hint.textContent = message;
  }

  function clearFieldError(input, hint, original) {
    input.removeAttribute('aria-invalid');
    hint.classList.remove('screen-accounts__field-error');
    hint.textContent = original;
  }

  function buildImportForm() {
    const textarea = h('textarea', {
      id: 'account-import-text',
      class: 'olk-input screen-accounts__import-text',
      rows: '5',
      autocomplete: 'off',
      spellcheck: 'false',
      placeholder: 'an.nguyen@example.com:matkhau:an.nguyen\nbinh@example.com|matkhau2|binh.tran',
      'aria-describedby': 'account-import-hint',
    });
    const hint = h('p', {
      class: 'olk-field__hint',
      id: 'account-import-hint',
      text: 'Mỗi dòng một tài khoản: user:pass:alias hoặc user|pass|alias. Dòng thiếu user hoặc pass sẽ bị bỏ qua.',
    });
    const result = h('div', { class: 'screen-accounts__import-result', role: 'status', 'aria-live': 'polite' });
    const button = h('button', { type: 'button', class: 'olk-btn olk-btn--primary' }, 'Nhập vào kho');

    button.addEventListener('click', async () => {
      if (state.importing) return;
      const text = textarea.value;
      const parsed = parseBulkText(text);
      if (parsed.entries.length === 0) {
        result.replaceChildren(
          h('p', { class: 'screen-accounts__form-error', text: 'Không có dòng hợp lệ để nhập. Mỗi dòng cần user và pass.' }),
          skippedList(parsed.skipped),
        );
        return;
      }
      state.importing = true;
      button.disabled = true;
      button.textContent = 'Đang nhập…';
      try {
        const data = await apiPost('/api/accounts/import', { text });
        const added = numberOr(data && data.added, parsed.entries.length);
        const updated = numberOr(data && data.updated, 0);
        const skipped = numberOr(data && data.skipped, parsed.skipped.length);
        result.replaceChildren(
          h('p', {
            class: 'screen-accounts__import-summary',
            text: `Đã thêm ${added} · Cập nhật ${updated} · Bỏ qua ${skipped}`,
          }),
          skippedList(parsed.skipped),
          skipped > parsed.skipped.length
            ? h('p', {
                class: 'screen-accounts__hint',
                text: `${skipped - parsed.skipped.length} dòng khác bị máy chủ bỏ qua (thiếu trường hoặc không hợp lệ).`,
              })
            : null,
        );
        textarea.value = '';
        toast(`Đã nhập tài khoản: thêm ${added}, cập nhật ${updated}.`, 'ok');
        await load({ silent: true, skipVerify: true });
      } catch (error) {
        result.replaceChildren(
          h('p', { class: 'screen-accounts__form-error', text: `Không nhập được: ${errorMessage(error)}` }),
        );
        toast('Không nhập được danh sách tài khoản.', 'danger');
      } finally {
        state.importing = false;
        button.disabled = false;
        button.textContent = 'Nhập vào kho';
      }
    });

    return {
      el: h(
        'section',
        { class: 'olk-card screen-accounts__import' },
        h('div', { class: 'olk-card__head' }, h('h2', { class: 'olk-card__title', text: 'Dán hàng loạt' })),
        h(
          'div',
          { class: 'olk-card__body' },
          h('p', {
            class: 'screen-accounts__banner-text screen-accounts__privacy',
            text: 'Cảnh báo: mật khẩu trong khung này chỉ được gửi tới máy chủ cục bộ 127.0.0.1. Khung không tự xóa — xóa nội dung sau khi nhập nếu dùng máy chung.',
          }),
          textarea,
          hint,
          h(
            'div',
            { class: 'screen-accounts__form-actions' },
            button,
            h(
              'button',
              {
                type: 'button',
                class: 'olk-btn olk-btn--ghost',
                'on:click': () => {
                  textarea.value = '';
                  result.replaceChildren();
                  textarea.focus();
                },
              },
              'Xóa khung',
            ),
          ),
          result,
        ),
      ),
    };
  }

  function parseBulkText(text) {
    const entries = [];
    const skipped = [];
    const lines = String(text == null ? '' : text).split(/\r?\n/);
    lines.forEach((rawLine, index) => {
      const line = rawLine.trim();
      if (!line) return;
      const separator = line.includes('|') ? '|' : ':';
      const parts = line.split(separator).map((part) => part.trim());
      if (parts.length < 2 || !parts[0] || !parts[1]) {
        skipped.push({ number: index + 1, line });
        return;
      }
      entries.push({ username: parts[0], password: parts[1], alias: parts.slice(2).join(separator) });
    });
    return { entries, skipped };
  }

  function skippedList(skipped) {
    if (!skipped || skipped.length === 0) return null;
    return h(
      'div',
      { class: 'screen-accounts__skipped' },
      h('p', { class: 'screen-accounts__skipped-title', text: `${skipped.length} dòng bị bỏ qua:` }),
      h(
        'ul',
        { class: 'screen-accounts__skipped-list' },
        skipped.map((item) =>
          h(
            'li',
            { class: 'screen-accounts__skipped-item' },
            h('span', { class: 'olk-mono', text: `Dòng ${item.number}` }),
            h('span', { class: 'screen-accounts__skipped-line', title: item.line, text: truncate(item.line, 80) }),
            h('span', { class: 'screen-accounts__hint', text: 'thiếu user hoặc pass' }),
          ),
        ),
      ),
    );
  }

  function numberOr(value, fallback) {
    const number = Number(value);
    return Number.isFinite(number) ? number : fallback;
  }

  async function toggleEnabled(account, button) {
    if (!state.alive) return;
    const previous = !!account.enabled;
    const next = !previous;
    account.enabled = next;
    paintSwitch(button, next);
    renderSummary();
    try {
      await apiPatch(`/api/accounts/${encodeURIComponent(selectorOf(account))}`, { enabled: next });
      toast(`${next ? 'Đã bật' : 'Đã tắt'} ${aliasOf(account)}.`, next ? 'ok' : 'info');
    } catch (error) {
      account.enabled = previous;
      paintSwitch(button, previous);
      renderSummary();
      toast(`Không đổi được trạng thái: ${errorMessage(error)}`, 'danger');
    }
  }

  async function removeAccount(account) {
    const alias = aliasOf(account);
    const selector = selectorOf(account);
    const confirmed = await ui.confirmDialog({
      title: 'Xóa tài khoản',
      message: `Tài khoản “${alias}” sẽ bị xóa khỏi kho trên máy này. Nhập đúng alias để xác nhận.`,
      confirmLabel: 'Xóa tài khoản',
      cancelLabel: 'Hủy',
      danger: true,
      requireText: alias,
    });
    if (!confirmed) return;
    try {
      await apiDelete(`/api/accounts/${encodeURIComponent(selector)}`);
      state.selected.delete(selector);
      toast(`Đã xóa tài khoản ${alias}.`, 'ok');
      await load({ silent: true, skipVerify: true });
    } catch (error) {
      toast(`Không xóa được tài khoản: ${errorMessage(error)}`, 'danger');
    }
  }

  function buildVerifySection() {
    const status = h('p', { class: 'screen-accounts__verify-status', text: 'Chưa có lượt kiểm tra nào.' });
    const elapsed = h('span', { class: 'screen-accounts__elapsed' });
    const log = h('div', {
      class: 'olk-log screen-accounts__log',
      role: 'log',
      'aria-live': 'polite',
      'aria-relevant': 'additions',
      'aria-label': 'Nhật ký kiểm tra đăng nhập',
    });
    const summary = h('pre', { class: 'screen-accounts__verify-summary' });
    state.elapsedEl = elapsed;
    state.verifyStatus = status;
    state.verifyLog = log;
    state.verifySummary = summary;

    return {
      el: h(
        'section',
        { class: 'olk-card screen-accounts__verify' },
        h(
          'div',
          { class: 'olk-card__head screen-accounts__verify-head' },
          h('h2', { class: 'olk-card__title', text: 'Nhật ký kiểm tra đăng nhập' }),
          elapsed,
        ),
        h(
          'div',
          { class: 'olk-card__body screen-accounts__verify-body' },
          h('p', {
            class: 'screen-accounts__hint',
            text: 'Kiểm tra mở một cửa sổ Chrome headless riêng và có thể mất khoảng một phút cho mỗi tài khoản. Nhật ký chỉ giữ 500 dòng gần nhất.',
          }),
          status,
          log,
          summary,
        ),
      ),
    };
  }

  function unwrapVerify(payload) {
    if (payload && typeof payload === 'object' && Object.prototype.hasOwnProperty.call(payload, 'verification')) {
      return payload.verification || null;
    }
    return payload || null;
  }

  async function loadVerifySnapshot() {
    try {
      const payload = await apiGet('/api/accounts/verify');
      const snapshot = unwrapVerify(payload);
      state.verifying = snapshot;
      renderVerification();
      if (snapshot && snapshot.running) {
        startTicker();
        startPolling();
      }
    } catch (_error) {
      state.verifying = null;
      renderVerification();
    }
  }

  function renderVerification() {
    const snapshot = state.verifying;
    const status = state.verifyStatus;
    const log = state.verifyLog;
    const summary = state.verifySummary;
    if (!status || !log || !summary) return;
    if (state.elapsedEl) state.elapsedEl.textContent = elapsedText();

    const hasHistory = snapshot && (
      snapshot.running
      || snapshot.startedAt
      || (Array.isArray(snapshot.lines) && snapshot.lines.length > 0)
    );
    if (!hasHistory) {
      status.textContent = 'Chưa có lượt kiểm tra nào. Chọn tài khoản rồi bấm “Kiểm tra đã chọn”.';
      log.replaceChildren(h('p', { class: 'screen-accounts__hint', text: 'Nhật ký sẽ xuất hiện ở đây.' }));
      summary.textContent = '';
      syncSelection();
      return;
    }

    if (snapshot.running) {
      status.textContent = `Đang chạy từ ${format.fmtTime(snapshot.startedAt)} · cửa sổ Chrome headless đang mở.`;
    } else {
      status.textContent = `Kết thúc lúc ${format.fmtTime(snapshot.finishedAt)} · mã thoát ${snapshot.exitCode == null ? '—' : snapshot.exitCode}.`;
    }

    const lines = Array.isArray(snapshot.lines) ? snapshot.lines.slice(-500) : [];
    if (lines.length === 0) {
      log.replaceChildren(
        h('p', {
          class: 'screen-accounts__hint',
          text: snapshot.running ? 'Đang khởi động Chrome…' : 'Lượt kiểm tra không ghi dòng nhật ký nào.',
        }),
      );
    } else {
      log.replaceChildren(
        ...lines.map((line) =>
          h(
            'div',
            { class: `olk-log__line${line.stream === 'err' ? ' olk-log__line--err' : ''}` },
            h('span', { class: 'olk-log__ts', text: format.fmtTime(line.ts) }),
            h('span', { class: 'olk-log__text', text: String(line.line == null ? '' : line.line) }),
          ),
        ),
      );
      if (snapshot.running) log.scrollTop = log.scrollHeight;
    }

    const summaryText = typeof snapshot.summary === 'string' && snapshot.summary.trim()
      ? snapshot.summary
      : snapshot.running
        ? 'Đang chờ tóm tắt…'
        : 'Không có tóm tắt cho lượt kiểm tra này.';
    summary.textContent = summaryText;
    syncSelection();
  }

  function elapsedText() {
    const snapshot = state.verifying;
    if (!snapshot) return '';
    const started = snapshot.startedAt ? new Date(snapshot.startedAt).getTime() : NaN;
    if (snapshot.running && Number.isFinite(started)) {
      return `Đã chạy ${format.fmtDuration(Date.now() - started)}`;
    }
    if (snapshot.startedAt && snapshot.finishedAt) {
      const finished = new Date(snapshot.finishedAt).getTime();
      if (Number.isFinite(started) && Number.isFinite(finished)) {
        return `Mất ${format.fmtDuration(finished - started)}`;
      }
    }
    return '';
  }

  function startTicker() {
    stopTicker();
    state.tickTimer = setInterval(() => {
      if (!state.alive) {
        stopTicker();
        return;
      }
      if (state.elapsedEl && state.elapsedEl.isConnected) {
        state.elapsedEl.textContent = elapsedText();
      }
    }, 1000);
  }

  function stopTicker() {
    if (state.tickTimer) {
      clearInterval(state.tickTimer);
      state.tickTimer = null;
    }
  }

  function startPolling() {
    stopPolling();
    state.pollTimer = setTimeout(pollVerify, 2000);
  }

  function stopPolling() {
    if (state.pollTimer) {
      clearTimeout(state.pollTimer);
      state.pollTimer = null;
    }
  }

  async function pollVerify() {
    if (!state.alive) return;
    try {
      const payload = await apiGet('/api/accounts/verify');
      const snapshot = unwrapVerify(payload);
      state.pollFailures = 0;
      state.verifying = snapshot;
      renderVerification();
      if (snapshot && snapshot.running) {
        startTicker();
        startPolling();
      } else {
        stopPolling();
        stopTicker();
        const ok = snapshot && snapshot.exitCode === 0;
        toast(ok ? 'Kiểm tra đăng nhập hoàn tất.' : 'Kiểm tra đăng nhập kết thúc với lỗi.', ok ? 'ok' : 'warn');
        await load({ silent: true, skipVerify: true });
      }
    } catch (error) {
      state.pollFailures += 1;
      if (state.pollFailures >= 5) {
        stopPolling();
        stopTicker();
        if (state.verifyStatus) {
          state.verifyStatus.textContent = `Mất kết nối khi theo dõi kiểm tra: ${errorMessage(error)}`;
        }
        return;
      }
      startPolling();
    }
  }

  async function startVerify(selectors) {
    const accounts = Array.from(new Set(selectors.filter(Boolean)));
    if (accounts.length === 0) {
      toast('Chọn ít nhất một tài khoản để kiểm tra.', 'warn');
      return;
    }
    if (isRunning()) {
      toast('Đang có lượt kiểm tra đăng nhập khác.', 'warn');
      return;
    }
    if (state.startBtn) state.startBtn.disabled = true;
    state.pollFailures = 0;
    try {
      const data = await apiPost('/api/accounts/verify', { accounts });
      state.verifying = unwrapVerify(data);
      if (!state.verifying) {
        state.verifying = unwrapVerify(await apiGet('/api/accounts/verify'));
      }
      renderVerification();
      startTicker();
      startPolling();
      if (verifySection.el && verifySection.el.isConnected) {
        verifySection.el.scrollIntoView({ block: 'nearest' });
      }
      if (!state.verifying || !state.verifying.running) {
        await load({ silent: true, skipVerify: true });
      }
    } catch (error) {
      toast(`Không bắt đầu được kiểm tra: ${errorMessage(error)}`, 'danger');
      syncSelection();
    }
  }
}
