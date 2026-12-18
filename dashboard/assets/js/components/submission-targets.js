export function createSubmissionTargets(h, id, initial, onChange = () => {}) {
  const groups = [
    {
      key: 'time',
      title: 'Mốc nộp tự động',
      fields: [
        { key: 'minMinutes', label: 'Phút mục tiêu', fallback: '' },
        { key: 'jitterMinutes', label: 'Số phút cộng ngẫu nhiên tối đa', fallback: 2 },
      ],
    },
    {
      key: 'score',
      title: 'Điểm mục tiêu',
      fields: [
        { key: 'target', label: 'Điểm mục tiêu (0–10)', max: 10, fallback: '' },
        { key: 'jitter', label: 'Biên độ điểm (±)', max: 10, fallback: 0.5 },
      ],
    },
  ].map(group => {
    const toggle = h('input', { type: 'checkbox', id: `${id}-${group.key}` });
    const fields = group.fields.map(field => ({
      ...field,
      input: h('input', {
        class: 'olk-input',
        type: 'text',
        inputmode: 'decimal',
        id: `${id}-${field.key}`,
      }),
    }));
    function sync() {
      for (const { input } of fields) input.disabled = !toggle.checked;
    }
    toggle.addEventListener('change', () => {
      sync();
      onChange();
    });
    for (const { input } of fields) input.addEventListener('input', onChange);
    const element = h('fieldset', { class: 'olk-targets__group' },
      h('legend', { class: 'olk-targets__legend' }, group.title),
      h('label', { class: 'olk-targets__toggle', for: toggle.id }, toggle, 'Bật'),
      h('div', { class: 'olk-targets__fields' }, fields.map(field =>
        h('div', { class: 'olk-field' },
          h('label', { for: field.input.id }, field.label),
          field.input,
        ),
      )),
    );
    return { ...group, toggle, fields, element, sync };
  });

  function set(value) {
    for (const group of groups) {
      group.toggle.checked = !!value?.[group.key];
      for (const field of group.fields) {
        field.input.value = String(value?.[group.key]?.[field.key] ?? field.fallback);
      }
      group.sync();
    }
  }

  function read() {
    const value = {};
    for (const group of groups) {
      value[group.key] = null;
      if (!group.toggle.checked) continue;
      const numbers = {};
      for (const { input, key, label, max } of group.fields) {
        const raw = input.value.trim();
        const number = Number(raw.replace(',', '.'));
        if (!/^\d+(?:[.,]\d+)?$/.test(raw) || !Number.isFinite(number) || number > (max ?? Infinity)) {
          return { error: `${label} cần là số từ 0${max === undefined ? ' trở lên' : ` đến ${max}`}.` };
        }
        numbers[key] = number;
      }
      value[group.key] = numbers;
    }
    return { value };
  }

  set(initial);
  return { element: h('div', { class: 'olk-targets' }, groups.map(group => group.element)), read, set };
}
