(function (root, factory) {
  const mod = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = mod;
  else {
    root.OnluyenKit = root.OnluyenKit || {};
    root.OnluyenKit.contentExtract = mod;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  'use strict';

  const domUtils = typeof require === 'function'
    ? require('./dom-utils')
    : root.OnluyenKit?.domUtils;

  class ReadError extends Error {
    constructor(status, message) {
      super(message);
      this.status = status;
    }
  }

  const fail = message => { throw new ReadError('unsupported', message); };
  const incomplete = message => { throw new ReadError('incomplete', message); };

  const aliases = {
    le: '≤', leq: '≤', leqslant: '≤', ge: '≥', geq: '≥', geqslant: '≥',
    ne: '≠', neq: '≠', lt: '<', gt: '>', approx: '≈', sim: '∼', simeq: '≃',
    cong: '≅', equiv: '≡', propto: '∝', perp: '⊥', parallel: '∥', mid: '|', nmid: '∤',
    ll: '≪', gg: '≫', pm: '±', mp: '∓', times: '×', cdot: '·', div: '÷',
    star: '⋆', ast: '*', bullet: '•', diamond: '⋄', oplus: '⊕', otimes: '⊗', odot: '⊙',
    cup: '∪', cap: '∩', in: '∈', notin: '∉', subset: '⊂', subseteq: '⊆',
    supset: '⊃', supseteq: '⊇', setminus: '∖', backslash: '∖', emptyset: '∅', varnothing: '∅',
    infty: '∞', forall: '∀', exists: '∃', neg: '¬', land: '∧', lor: '∨',
    to: '→', rightarrow: '→', leftarrow: '←', leftrightarrow: '↔',
    Rightarrow: '⇒', Leftarrow: '⇐', Leftrightarrow: '⇔', iff: '⇔', implies: '⇒', impliedby: '⇐',
    mapsto: '↦', uparrow: '↑', downarrow: '↓', updownarrow: '↕', nearrow: '↗', searrow: '↘',
    longrightarrow: '→', longleftarrow: '←', longleftrightarrow: '↔',
    Longrightarrow: '⇒', Longleftrightarrow: '⇔',
    alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', theta: 'θ', pi: 'π', lambda: 'λ',
    mu: 'μ', nu: 'ν', xi: 'ξ', rho: 'ρ', tau: 'τ', phi: 'ϕ', varphi: 'φ', psi: 'ψ',
    eta: 'η', zeta: 'ζ', epsilon: 'ϵ', varepsilon: 'ε', sigma: 'σ', omega: 'ω',
    chi: 'χ', kappa: 'κ', upsilon: 'υ', iota: 'ι', omicron: 'ο',
    vartheta: 'ϑ', varpi: 'ϖ', varrho: 'ϱ', varsigma: 'ς',
    Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ', Pi: 'Π',
    Sigma: 'Σ', Upsilon: 'Υ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω',
    sum: '∑', prod: '∏', int: '∫', oint: '∮', partial: '∂', nabla: '∇',
    lbrace: '{', rbrace: '}', lbrack: '[', rbrack: ']', lvert: '|', rvert: '|', vert: '|',
    Vert: '‖', '|': '‖', langle: '⟨', rangle: '⟩', lfloor: '⌊', rfloor: '⌋', lceil: '⌈', rceil: '⌉',
    ell: 'ℓ', dots: '…', ldots: '…', cdots: '⋯', vdots: '⋮', ddots: '⋱',
    prime: '′', circ: '∘', deg: '°', degree: '°', celsius: '℃', hbar: 'ℏ', AA: 'Å',
    angle: '∠', measuredangle: '∡', triangle: '△', square: '□', Box: '□',
    aleph: 'ℵ', Re: 'ℜ', Im: 'ℑ', wp: '℘',
    percent: '%', '%': '%', '&': '&', '#': '#', '$': '$', _: '_', colon: ':'
  };

  const functions = new Set([
    'sin', 'cos', 'tan', 'tg', 'cot', 'cotg', 'sec', 'csc', 'cosec',
    'arcsin', 'arccos', 'arctan', 'arccot', 'sinh', 'cosh', 'tanh',
    'log', 'lg', 'ln', 'exp', 'lim', 'liminf', 'limsup',
    'max', 'min', 'sup', 'inf', 'det', 'gcd', 'lcm', 'mod', 'deg', 'dim', 'ker', 'arg', 'sgn'
  ]);

  const vulgar = {
    '½': ['1', '2'], '⅓': ['1', '3'], '⅔': ['2', '3'], '¼': ['1', '4'], '¾': ['3', '4'],
    '⅕': ['1', '5'], '⅖': ['2', '5'], '⅗': ['3', '5'], '⅘': ['4', '5'],
    '⅙': ['1', '6'], '⅚': ['5', '6'], '⅛': ['1', '8'], '⅜': ['3', '8'], '⅝': ['5', '8'], '⅞': ['7', '8']
  };

  const supers = Object.fromEntries(Array.from('⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁽⁾ⁿ').map((c, i) => [c, Array.from('0123456789+-()n')[i]]));
  const subs = Object.fromEntries(Array.from('₀₁₂₃₄₅₆₇₈₉₊₋₍₎').map((c, i) => [c, Array.from('0123456789+-()')[i]]));

  function row(items) {
    const flat = items.flatMap(item => item?.t === 'row' ? item.items : item ? [item] : []);
    return flat.length === 1 ? flat[0] : { t: 'row', items: flat };
  }

  function symbol(value) {
    if (!value) return { t: 'row', items: [] };
    if (value === '″' || value === '‴') return row(Array.from({ length: value === '″' ? 2 : 3 }, () => ({ t: 'symbol', v: '′' })));
    if (value === '℃') return row([{ t: 'symbol', v: '°' }, { t: 'symbol', v: 'C' }]);
    if (value === '℉') return row([{ t: 'symbol', v: '°' }, { t: 'symbol', v: 'F' }]);
    const set = { 'ℕ': 'N', 'ℤ': 'Z', 'ℚ': 'Q', 'ℝ': 'R', 'ℂ': 'C' }[value];
    if (set) return { t: 'style', style: 'mathbb', body: { t: 'symbol', v: set } };
    return {
      t: 'symbol',
      v: value
        .replace(/[−–﹣－]/g, '-')
        .replace(/⩽/g, '≤')
        .replace(/⩾/g, '≥')
        .replace(/⧵/g, '∖')
        .replace(/\u00b5/g, 'μ')
        .replace(/\u2126/g, 'Ω')
        .replace(/\u22c5/g, '·')
        .replace(/\u2217/g, '*')
    };
  }

  function degreeScript(node) {
    if (node.t !== 'script' || node.sup?.t !== 'symbol' || node.sup.v !== '∘') return node;
    if (node.base.t === 'row' && node.base.items.length) return node;
    const base = node.sub ? { ...node, sup: null } : node.base;
    return row([base, symbol('°')]);
  }

  function latexDegrees(node) {
    const result = { ...node };
    if (result.items) result.items = result.items.map(latexDegrees);
    if (result.rows) result.rows = result.rows.map(cells => cells.map(latexDegrees));
    for (const key of ['base', 'sub', 'sup', 'numerator', 'denominator', 'body', 'degree', 'top', 'bottom', 'presub', 'presup']) {
      if (result[key]) result[key] = latexDegrees(result[key]);
    }
    return result.t === 'row' ? row(result.items) : degreeScript(result);
  }

  function fenced(open, body, close) {
    if ([open, close].some(value => value && !['(', ')', '[', ']', '{', '}', '|', '‖', '⟨', '⟩', '⌊', '⌋', '⌈', '⌉'].includes(value))) {
      fail('Ký hiệu ngoặc chưa hỗ trợ');
    }
    if (open && close) return row([symbol(open), body, symbol(close)]);
    if (!open && !close) return body;
    return { t: 'fenced', open: open || null, body, close: close || null };
  }

  const entities = {
    amp: '&', lt: '<', gt: '>', quot: '"', apos: "'",
    nbsp: ' ', emsp: ' ', ensp: ' ', thinsp: ' ',
    lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”',
    ndash: '–', mdash: '—', hellip: '…',
    le: '≤', leq: '≤', ge: '≥', geq: '≥', ne: '≠',
    minus: '−', plusmn: '±', times: '×', divide: '÷',
    cup: '∪', cap: '∩', infin: '∞', isin: '∈', notin: '∉',
    radic: '√', deg: '°', micro: 'μ', ohm: 'Ω', middot: '·',
    equiv: '≡', sigma: 'σ', pi: 'π', Sigma: 'Σ', Pi: 'Π'
  };

  const decode = s => String(s).replace(/&(#x[\da-f]+|#\d+|[A-Za-z]+);/gi, (all, code) => {
    if (code[0] === '#') {
      const n = code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : Number(code.slice(1));
      return n >= 0 && n <= 0x10ffff ? String.fromCodePoint(n) : all;
    }
    return entities[code] || entities[code.toLowerCase()] || all;
  });

  // Older caches split a named HTML entity like "&pi;" into a text segment
  // ending in "&" plus a plain segment "pi;". Rejoin that artifact so cached
  // snapshots canonicalize like fresh sources.
  function rejoinSplitEntities(segments) {
    const out = [];
    for (let index = 0; index < segments.length; index++) {
      const segment = segments[index];
      const next = segments[index + 1];
      const match = segment?.format === 'text' && typeof segment.raw === 'string' && /&[A-Za-z]*$/.test(segment.raw)
        ? String(next?.raw || '').match(/^([A-Za-z][A-Za-z0-9]*);$/)
        : null;
      if (next?.format === 'plain' && match && decode(`&${match[1]};`) !== `&${match[1]};`) {
        let raw = segment.raw + next.raw;
        let following = index + 2;
        while (segments[following]?.format === 'text') {
          raw += segments[following].raw;
          following++;
        }
        out.push({ ...segment, raw });
        index = following - 1;
        continue;
      }
      out.push(segment);
    }
    return out;
  }

  const NOOP_ZERO_COMMANDS = new Set([
    'middle', 'big', 'Big', 'bigg', 'Bigg', 'bigl', 'bigr', 'Bigl', 'Bigr', 'biggl', 'biggr', 'Biggl', 'Biggr',
    'limits', 'nolimits', 'quad', 'qquad', 'space', 'enspace', 'thinspace', 'medspace', 'thickspace',
    ',', ';', '!', ':', ' ', 'rm', 'rmfamily', 'it', 'itshape', 'bf', 'sl', 'sf', 'tt',
    'displaystyle', 'textstyle', 'scriptstyle', 'scriptscriptstyle', 'strut', 'notag', 'nonumber',
    'allowbreak', 'hfill', 'noindent', 'centering'
  ]);

  const SKIP_ONE_ARG_COMMANDS = new Set([
    'color', 'hspace', 'vspace', 'kern', 'mkern', 'tag', 'phantom', 'hphantom', 'vphantom'
  ]);

  const UNWRAP_ONE_ARG_COMMANDS = new Set([
    'mathrm', 'textrm', 'textbf', 'textit', 'textsf', 'texttt', 'bold', 'boldsymbol', 'bm',
    'cancel', 'bcancel', 'xcancel', 'boxed', 'si', 'unit', 'mathit', 'mathnormal',
    'mathord', 'mathbin', 'mathrel', 'mathop'
  ]);

  function tokenize(raw) {
    const tokens = [];
    const source = decode(raw);
    if (source.length > 65536) fail('Công thức quá dài');
    const fnList = [...functions].sort((a, b) => b.length - a.length).join('|');
    const fnRe = new RegExp(`^(${fnList})(?![A-Za-z])`);
    for (let i = 0; i < source.length;) {
      const c = source[i];
      if (/\s/.test(c)) { i++; continue; }
      if (c === '\\') {
        if (source[i + 1] === '\\') { tokens.push({ k: 'break', v: '\\\\' }); i += 2; continue; }
        const m = source.slice(i + 1).match(/^[A-Za-z]+|^./u);
        if (!m) incomplete('Lệnh LaTeX bị cắt');
        if (['text', 'operatorname'].includes(m[0])) {
          const rest = source.slice(i + 1 + m[0].length);
          const openMatch = rest.match(/^\s*\{/);
          if (!openMatch) incomplete(`Thiếu nhóm văn bản của \\${m[0]}`);
          let cursor = openMatch[0].length;
          let braceDepth = 1;
          let inner = '';
          while (cursor < rest.length && braceDepth > 0) {
            const ch = rest[cursor++];
            if (ch === '\\' && cursor < rest.length) {
              inner += ch + rest[cursor++];
              continue;
            }
            if (ch === '{') braceDepth++;
            else if (ch === '}') {
              braceDepth--;
              if (braceDepth === 0) break;
            }
            inner += ch;
          }
          if (braceDepth !== 0) incomplete(`Thiếu nhóm văn bản của \\${m[0]}`);
          // Normalize simple nested commands inside \text{...} like \text{m/s}, \text{30^\circ C}, \text{\%}
          if (/\\/.test(inner)) {
            const simplified = inner
              .replace(/\\(?:circ|deg|degree)\b/g, '°')
              .replace(/\\(?:Omega)\b/g, 'Ω')
              .replace(/\\(?:mu)\b/g, 'μ')
              .replace(/\\([%&#$_])/g, '$1')
              .replace(/\\(?:mathrm|textbf|textit|textsf|texttt|textrm)\s*\{([^{}]*)\}/g, '$1')
              .replace(/\\(?:,|;|!|:|quad|qquad|space)\b/g, ' ');
            if (/\\/.test(simplified)) fail('Lệnh bên trong văn bản toán chưa hỗ trợ');
            inner = simplified;
          }
          tokens.push({ k: m[0] === 'text' ? 'literaltext' : 'literalfunc', v: inner.replace(/\s+/g, ' ').trim() });
          i += 1 + m[0].length + cursor;
          continue;
        }
        tokens.push({ k: 'cmd', v: m[0] });
        i += m[0].length + 1;
        continue;
      }
      if (supers[c] || subs[c]) {
        const map = supers[c] ? supers : subs;
        let value = '';
        while (map[source[i]]) value += map[source[i++]];
        tokens.push({ k: map === supers ? 'sup' : 'sub', v: value });
        continue;
      }
      if (vulgar[c]) { tokens.push({ k: 'vulgar', v: c }); i++; continue; }
      if (c === '√') { tokens.push({ k: 'cmd', v: 'sqrt', plain: true }); i++; continue; }
      if (["'", '′', '″', '‴'].includes(c)) {
        tokens.push({ k: 'prime', v: c === '″' ? 2 : c === '‴' ? 3 : 1 });
        i++;
        continue;
      }
      const accent = { '\u20d7': 'vec', '\u0304': 'bar', '\u0302': 'hat', '\u0307': 'dot', '\u0308': 'ddot', '\u0332': 'underline' }[c];
      if (accent) { tokens.push({ k: 'accent', v: accent }); i++; continue; }
      const num = source.slice(i).match(/^\d+(?:\.\d+)?/);
      if (num) { tokens.push({ k: 'number', v: num[0] }); i += num[0].length; continue; }
      const fn = source.slice(i).match(fnRe);
      if (fn) { tokens.push({ k: 'fn', v: fn[0] }); i += fn[0].length; continue; }
      if (source.slice(i, i + 2) === '<=' || source.slice(i, i + 2) === '>=') {
        tokens.push({ k: 'char', v: source[i] === '<' ? '≤' : '≥' });
        i += 2;
        continue;
      }
      if ('{}^_&'.includes(c)) tokens.push({ k: c, v: c });
      else if (/\p{L}/u.test(c)) tokens.push({ k: 'char', v: c });
      else if ('+-−–﹣－=<>≤≥⩽⩾≠±∓×·⋅÷/(),;:[]|∪∩∈∉⊂⊆⊃⊇∖⧵∅∞∀∃¬∧∨→←⇒⇐⇔↔↑↓↕∑∏∫∮∂∇⟨⟩…⋯.!°∘≈∼≃≅≡∝⊥∥∠△□ℏÅ≪≫%℃℉µΩ∗*?!@~“”‘’"\''.includes(c)) {
        tokens.push({ k: 'char', v: c });
      } else {
        fail(`Ký hiệu chưa hỗ trợ: ${c}`);
      }
      i++;
    }
    return tokens;
  }

  // Merge a split decimal separator (MathML <mn>0</mn><mo>,</mo><mn>47</mn> or
  // LaTeX 0,47) into one number only when the context is unambiguous: a comma
  // right after an opening fence or comma separator belongs to a tuple,
  // interval, function-argument list or comma list and must stay split.
  function mergeDecimalItems(items) {
    const out = [];
    for (let i = 0; i < items.length; i++) {
      const cur = items[i];
      const sep = items[i + 1];
      const next = items[i + 2];
      const prev = out[out.length - 1];
      const after = items[i + 3];
      const afterNext = items[i + 4];
      const blockedByPrev = sep?.v === ','
        && prev?.t === 'symbol' && [',', '(', '[', '{'].includes(prev.v);
      // A comma followed by another number separator (`,` or `.`) is a list
      // separator: 1,2,3 or 1,2.3 (MathML splits 2.3 into 2 . 3).
      const nextStartsDecimal = after?.t === 'symbol' && (after.v === ',' || after.v === '.')
        && afterNext?.t === 'number';
      if (cur?.t === 'number' && /^\d+$/.test(cur.v)
          && sep?.t === 'symbol' && (sep.v === ',' || sep.v === '.')
          && next?.t === 'number' && /^\d+$/.test(next.v)
          && !blockedByPrev
          && prev?.t !== 'number'
          && !(sep.v === ',' && nextStartsDecimal)) {
        out.push({ t: 'number', v: `${cur.v}.${next.v}` });
        i += 2;
        continue;
      }
      out.push(cur);
    }
    return out;
  }

  function parseLatex(raw, plain = false) {
    const tokens = tokenize(raw);
    let pos = 0, depth = 0, plainMode = plain;
    const peek = () => tokens[pos];

    function argument(allowEmptyBase = false, texArgument = false) {
      const previousMode = plainMode;
      if (texArgument) plainMode = false;
      try {
        if (!peek()) incomplete('Thiếu đối số công thức');
        if (peek().k === '{') {
          pos++;
          plainMode = false;
          const value = sequence(() => peek()?.k === '}', true);
          if (peek()?.k !== '}') incomplete('Thiếu dấu }');
          if (value.t === 'row' && !value.items.length && !(allowEmptyBase && ['^', '_'].includes(tokens[pos + 1]?.k))) {
            incomplete('Đối số công thức trống');
          }
          pos++;
          return value;
        }
        if (plainMode && peek().v === '(') {
          pos++;
          const value = sequence(() => peek()?.v === ')');
          if (peek()?.v !== ')') incomplete('Đối số chưa đóng ngoặc');
          pos++;
          return value;
        }
        if (peek().k === 'number' && peek().v.length > 1) {
          if (plainMode) fail('Đối số nhiều chữ số cần ngoặc {...}');
          const value = peek().v;
          tokens.splice(pos, 1, { k: 'number', v: value[0] }, { k: 'number', v: value.slice(1) });
        }
        return atom(plainMode);
      } finally {
        plainMode = previousMode;
      }
    }

    const commandArgument = () => argument(false, true);

    function rawGroup() {
      if (peek()?.k !== '{') incomplete('Thiếu nhóm {...}');
      pos++;
      let result = '', nesting = 1;
      while (peek()) {
        const token = tokens[pos++];
        if (token.k === '{') nesting++;
        if (token.k === '}' && --nesting === 0) return result;
        result += token.k === 'cmd' ? '\\' + token.v : token.v;
      }
      incomplete('Nhóm LaTeX bị cắt');
    }

    function groupSpan(start = pos) {
      if (tokens[start]?.k !== '{') return null;
      let depth = 0;
      for (let i = start; i < tokens.length; i++) {
        if (tokens[i].k === '{') depth++;
        else if (tokens[i].k === '}' && --depth === 0) return { end: i };
      }
      return null;
    }

    function groupIsEffectivelyEmpty(start, end) {
      for (let i = start + 1; i < end; i++) {
        const token = tokens[i];
        if (token.k === '{' || token.k === '}') continue;
        if (token.k === 'cmd' && NOOP_ZERO_COMMANDS.has(token.v)) continue;
        return false;
      }
      return true;
    }

    function atom(allowFence = true) {
      if (++depth > 128) fail('Công thức lồng quá sâu');
      try {
        const token = tokens[pos++];
        if (!token) incomplete('Thiếu thành phần công thức');
        if (token.k === 'number') {
          if (peek()?.v === '/' && tokens[pos + 1]?.k === 'number') {
            pos++;
            const denominator = tokens[pos++];
            if (peek()?.v === '/' || ['^', '_', 'sup', 'sub'].includes(peek()?.k)) {
              fail('Phân số dùng / mơ hồ; hãy dùng LaTeX với tử/mẫu rõ ràng');
            }
            return { t: 'fraction', numerator: { t: 'number', v: token.v }, denominator: { t: 'number', v: denominator.v } };
          }
          return { t: 'number', v: token.v };
        }
        if (token.k === 'literalfunc') return { t: 'function', v: token.v };
        if (token.k === 'literaltext') return { t: 'textmath', style: 'text', body: { t: 'literal', v: token.v } };
        if (token.k === 'vulgar') return { t: 'fraction', numerator: { t: 'number', v: vulgar[token.v][0] }, denominator: { t: 'number', v: vulgar[token.v][1] } };
        if (token.k === 'fn') return { t: 'function', v: token.v };
        if (plainMode && (token.k === '{' || token.k === '}')) return symbol(token.v);
        if (token.k === '{') {
          const span = groupSpan(pos - 1);
          const scriptNext = ['^', '_', 'sup', 'sub'].includes(tokens[span ? span.end + 1 : -1]?.k);
          if (span && !scriptNext && groupIsEffectivelyEmpty(pos - 1, span.end)) {
            pos = span.end + 1;
            return null;
          }
          pos--; return argument(true);
        }
        if (token.k === 'char') {
          if (allowFence && ['(', '['].includes(token.v)) {
            const body = sequence(() => peek()?.k === 'char' && [')', ']'].includes(peek().v));
            if (!peek()) incomplete('Ngoặc công thức chưa đóng');
            return row([symbol(token.v), body, symbol(tokens[pos++].v)]);
          }
          return symbol(token.v);
        }
        if (token.k !== 'cmd') fail(`Thành phần sai vị trí: ${token.v}`);
        const name = token.v;
        if (aliases[name]) return symbol(aliases[name]);
        if (functions.has(name)) return { t: 'function', v: name };
        if (name === 'left') {
          const delimiter = () => {
            const next = tokens[pos++];
            if (!next) incomplete('Thiếu ký hiệu ngoặc của left/right');
            const value = next.k === 'cmd' ? aliases[next.v] || next.v : next.v;
            if (value === '.') return null;
            if (!['(', ')', '[', ']', '{', '}', '|', '‖', '⟨', '⟩', '⌊', '⌋', '⌈', '⌉'].includes(value)) {
              fail(`Ký hiệu ngoặc chưa hỗ trợ: ${value}`);
            }
            return value;
          };
          const open = delimiter();
          const body = sequence(() => peek()?.k === 'cmd' && peek()?.v === 'right');
          if (!peek()) incomplete('Thiếu right của ngoặc LaTeX');
          pos++;
          return fenced(open, body, delimiter());
        }
        if (name === 'right') incomplete('Ngoặc right không có left');
        if (NOOP_ZERO_COMMANDS.has(name)) {
          // Font/style switches may carry an explicit group: \rm{  } (malformed
          // API source) is a no-op, \rm{GB} unwraps to its contents.
          if (peek()?.k === '{') {
            const span = groupSpan();
            const scriptNext = ['^', '_', 'sup', 'sub'].includes(tokens[span ? span.end + 1 : -1]?.k);
            if (span && !scriptNext && groupIsEffectivelyEmpty(pos, span.end)) {
              pos = span.end + 1;
              return null;
            }
            if (span && ['rm', 'rmfamily', 'it', 'itshape', 'bf', 'sl', 'sf', 'tt',
              'displaystyle', 'textstyle', 'scriptstyle', 'scriptscriptstyle'].includes(name)) {
              pos++;
              const value = sequence(() => peek()?.k === '}', true);
              if (peek()?.k !== '}') incomplete('Thiếu dấu }');
              pos++;
              return value;
            }
          }
          return null;
        }
        if (SKIP_ONE_ARG_COMMANDS.has(name)) {
          if (peek()?.k === '{') rawGroup();
          else if (peek()) pos++;
          return null;
        }
        if (name === 'textcolor') {
          if (peek()?.k === '{') rawGroup();
          else if (peek()) pos++;
          return commandArgument();
        }
        if ('{}[]|'.includes(name)) return symbol(name);
        if (['frac', 'dfrac', 'tfrac', 'cfrac'].includes(name)) {
          return { t: 'fraction', numerator: commandArgument(), denominator: commandArgument() };
        }
        if (['binom', 'dbinom', 'tbinom'].includes(name)) {
          return { t: 'binom', top: commandArgument(), bottom: commandArgument() };
        }
        if (name === 'sqrt') {
          let degree = { t: 'number', v: '2' };
          if (peek()?.v === '[') {
            pos++;
            degree = sequence(() => peek()?.v === ']');
            if (peek()?.v !== ']') incomplete('Thiếu ] ở bậc căn');
            pos++;
          }
          return { t: 'root', degree, body: token.plain ? argument() : commandArgument() };
        }
        if (UNWRAP_ONE_ARG_COMMANDS.has(name)) {
          return commandArgument();
        }
        if (['text', 'operatorname', 'mathbb', 'mathbf', 'mathcal', 'mathsf'].includes(name)) {
          const value = commandArgument();
          if (name === 'operatorname') return { t: 'function', v: render(value) };
          return { t: name === 'text' ? 'textmath' : 'style', style: name, body: value };
        }
        if (['vec', 'overrightarrow', 'hat', 'widehat', 'bar', 'overline', 'dot', 'ddot', 'underline', 'tilde', 'widetilde'].includes(name)) {
          return {
            t: 'accent',
            kind: ({ overrightarrow: 'vec', widehat: 'hat', overline: 'bar', widetilde: 'tilde' })[name] || name,
            body: commandArgument()
          };
        }
        if (name === 'overset' || name === 'underset') {
          const mark = commandArgument();
          const base = commandArgument();
          return {
            t: 'script',
            base,
            sub: name === 'underset' ? mark : null,
            sup: name === 'overset' ? mark : null
          };
        }
        if (name === 'begin') {
          const env = rawGroup();
          if (!['matrix', 'pmatrix', 'bmatrix', 'vmatrix', 'Vmatrix', 'cases', 'aligned', 'array'].includes(env)) {
            fail(`Môi trường chưa hỗ trợ: ${env}`);
          }
          if (env === 'array') rawGroup();
          const rows = [], cells = [];
          const flush = () => { rows.push(cells.splice(0)); };
          while (peek() && !(peek().k === 'cmd' && peek().v === 'end')) {
            cells.push(sequence(() => peek()?.k === '&' || peek()?.k === 'break' || (peek()?.k === 'cmd' && peek()?.v === 'end'), true));
            if (peek()?.k === '&') { pos++; continue; }
            if (peek()?.k === 'break') { pos++; flush(); continue; }
          }
          if (!peek()) incomplete(`Thiếu end của ${env}`);
          pos++;
          if (rawGroup() !== env) fail('Môi trường đóng không khớp');
          if (cells.length) flush();
          const table = { t: 'table', rows };
          const brackets = { pmatrix: ['(', ')'], bmatrix: ['[', ']'], vmatrix: ['|', '|'], Vmatrix: ['‖', '‖'], cases: ['{', null] }[env];
          return brackets ? fenced(brackets[0], table, brackets[1]) : table;
        }
        fail(`Lệnh LaTeX chưa hỗ trợ: \\${name}`);
      } finally {
        depth--;
      }
    }

    function sequence(stop = () => false, mergeDecimal = false) {
      const items = [];
      while (peek() && !stop()) {
        if (peek().k === 'prime') {
          let count = 0;
          while (peek()?.k === 'prime') count += tokens[pos++].v;
          const base = items.pop() || row([]);
          if (base.t === 'script' && base.sup) fail('Chỉ số bị lặp');
          const script = base.t === 'script' ? { ...base } : { t: 'script', base, sub: null, sup: null };
          script.sup = row(Array.from({ length: count }, () => symbol('′')));
          items.push(script);
          continue;
        }
        if (peek().k === 'accent') {
          const token = tokens[pos++], body = items.pop();
          if (!body) fail('Dấu trên biến không có cơ số');
          items.push({ t: 'accent', kind: token.v, body });
          continue;
        }
        if (peek().k === 'char' && peek().v === '°' && items.length) {
          pos++;
          items.push(degreeScript({ t: 'script', base: items.pop(), sub: null, sup: symbol('∘') }));
          continue;
        }
        if (['^', '_', 'sup', 'sub'].includes(peek().k)) {
          const token = tokens[pos++];
          const base = items.pop();
          if (!base) fail('Chỉ số không có cơ số');
          const value = ['sup', 'sub'].includes(token.k) ? parseLatex(token.v) : argument();
          const key = ['^', 'sup'].includes(token.k) ? 'sup' : 'sub';
          const script = base.t === 'script' ? { ...base } : { t: 'script', base, sub: null, sup: null };
          if (script[key]) fail('Chỉ số bị lặp');
          script[key] = value;
          items.push(script);
          continue;
        }
        const value = atom();
        if (value) items.push(value);
      }
      return row(mergeDecimal ? mergeDecimalItems(items) : items);
    }

    return latexDegrees(sequence(() => false, true));
  }

  function markup(source, contentOnly = false) {
    if (!contentOnly && source.length > 262144) fail('Nội dung quá dài');
    const root = { name: '#root', attrs: {}, nodes: [] }, stack = [root];
    let contentLength = 0, skipped = null, skipDepth = 0;
    const account = size => {
      contentLength += size;
      if (contentLength > 262144) fail('Nội dung văn bản/công thức quá dài');
    };
    source = source.replace(/<(?!\/?[A-Za-z][\w:-]*(?:\s|\/?>)|!--)/g, '&lt;');
    const parts = source.matchAll(/<!--[\s\S]*?-->|<(?:"[^"]*"|'[^']*'|[^'">])*>|[^<]+/g);
    for (const match of parts) {
      const part = match[0];
      if (skipped) {
        if (new RegExp(`^<\\/${skipped}\\s*>$`, 'i').test(part)) skipDepth--;
        else if (new RegExp(`^<${skipped}(?:\\s|>)`, 'i').test(part) && !/\/\s*>$/.test(part)) skipDepth++;
        if (!skipDepth) skipped = null;
        continue;
      }
      if (part.startsWith('<!--')) continue;
      if (part.startsWith('<!') || part.startsWith('<?')) fail('Khai báo XML chưa hỗ trợ');
      if (!part.startsWith('<')) { account(part.length); stack.at(-1).nodes.push(decode(part)); continue; }
      const closing = part.match(/^<\/([\w:-]+)\s*>$/);
      if (closing) {
        account(closing[1].length + 3);
        if (stack.length === 1 || stack.at(-1).name !== closing[1].toLowerCase().split(':').at(-1)) incomplete('Thẻ đóng không khớp');
        stack.pop();
        continue;
      }
      const open = part.match(/^<([\w:-]+)([\s\S]*?)\/?\s*>$/);
      if (!open) incomplete('Thẻ bị cắt');
      const name = open[1].toLowerCase().split(':').at(-1);
      const inMath = !contentOnly || name === 'math' || stack.some(node => node.name === 'math');
      const attrs = {};
      if (inMath || name !== 'img') {
        for (const attr of open[2].matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
          const key = attr[1].toLowerCase();
          if (inMath || ['data-latex', 'type'].includes(key)) attrs[key] = decode(attr[2] ?? attr[3]);
          else if (key === 'class') {
            const responseClasses = decode(attr[2] ?? attr[3]).split(/\s+/)
              .filter(value => value === 'answer-input' || /^ans-span(?:-[\w-]+)?$/.test(value));
            if (responseClasses.length) attrs.class = responseClasses.join(' ');
          }
        }
      }
      if (contentOnly && !inMath && (['svg', 'style', 'audio', 'video'].includes(name) || name === 'script' && !/^math\/tex/.test(attrs.type || ''))) {
        if (!/\/\s*>$/.test(part)) { skipped = name; skipDepth = 1; }
        continue;
      }
      account(name.length + 2 + JSON.stringify(attrs).length);
      const node = { name, attrs, nodes: [] };
      stack.at(-1).nodes.push(node);
      if (!/\/\s*>$/.test(part) && !['br', 'img', 'hr', 'input', 'meta', 'link', 'wbr', 'source', 'track', 'embed', 'area', 'base', 'col', 'param'].includes(node.name)) stack.push(node);
      if (stack.length > 128) fail('Nội dung lồng quá sâu');
    }
    if (stack.length !== 1 || skipped) incomplete('Thẻ chưa đóng');
    return root;
  }

  const xmlText = node => typeof node === 'string' ? node : node.nodes.map(xmlText).join('');
  const elements = node => node.nodes.filter(n => typeof n !== 'string');
  const xmlSource = node => typeof node === 'string'
    ? node.replace(/&/g, '&amp;').replace(/</g, '&lt;')
    : `<${node.name}${Object.entries(node.attrs).map(([k, v]) => ` ${k}="${v.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"`).join('')}>${node.nodes.map(xmlSource).join('')}</${node.name}>`;

  function parseMathML(node) {
    const kids = elements(node);
    const args = n => { if (kids.length !== n) incomplete(`${node.name}: thiếu hoặc thừa đối số`); return kids.map(parseMathML); };
    switch (node.name.replace(/^.*:/, '')) {
      case 'math': case 'mrow': case 'mstyle': case 'mpadded': {
        const visibleKids = kids.filter((kid, i) => !(kid.name === 'mo' && xmlText(kid).trim() === '\u2061'
          && i > 0 && kids[i - 1].name === 'mi' && functions.has(xmlText(kids[i - 1]).trim())));
        const fenceRole = (kid, role) => kid?.name === 'mo'
          && (kid.attrs['data-mjx-texclass'] === role || kid.attrs.fence === 'true');
        const first = visibleKids[0], last = visibleKids.at(-1);
        let body;
        if (visibleKids.length >= 3 && fenceRole(first, 'OPEN') && fenceRole(last, 'CLOSE')
            && (!xmlText(first).trim() || !xmlText(last).trim())) {
          body = fenced(xmlText(first).trim(), row(visibleKids.slice(1, -1).map(parseMathML)), xmlText(last).trim());
        } else {
          body = row(visibleKids.map(parseMathML));
          if (body.t === 'row' && body.items.length === 2 && body.items[0].t === 'symbol'
              && body.items[0].v === '{' && body.items[1].t === 'table') body = fenced('{', body.items[1], null);
        }
        if (body.t === 'row') body = row(mergeDecimalItems(body.items));
        else if (body.t === 'fenced' && body.body?.t === 'row') body = { ...body, body: row(mergeDecimalItems(body.body.items)) };
        const variant = node.attrs.mathvariant;
        if (!variant || ['normal', 'italic'].includes(variant)) return body;
        const style = { 'double-struck': 'mathbb', bold: 'mathbf', script: 'mathcal', 'sans-serif': 'mathsf' }[variant];
        if (!style) fail(`mathvariant chưa hỗ trợ: ${variant}`);
        return { t: 'style', style, body };
      }
      case 'semantics': if (!kids.length) incomplete('MathML trống'); return parseMathML(kids[0]);
      case 'mi': {
        const text = xmlText(node).trim();
        const body = functions.has(text) ? { t: 'function', v: text } : row(Array.from(text).map(symbol));
        const style = node.attrs.mathvariant;
        if (style && !['normal', 'italic'].includes(style)) {
          const mapped = { 'double-struck': 'mathbb', bold: 'mathbf', script: 'mathcal', 'sans-serif': 'mathsf' }[style];
          if (!mapped) fail(`mathvariant chưa hỗ trợ: ${style}`);
          return { t: 'style', style: mapped, body };
        }
        return body;
      }
      case 'mn': {
        const value = xmlText(node).trim();
        const number = value.match(/^(\d+(?:[.,]\d+)?)(\.)?$/);
        if (!number) fail(`Số MathML chưa hỗ trợ: ${value}`);
        const atom = { t: 'number', v: number[1].replace(',', '.') };
        return number[2] ? row([atom, symbol('.')]) : atom;
      }
      case 'mo': {
        const value = xmlText(node).trim();
        if (value === '\u2061') fail('Hàm tùy biến với ApplyFunction chưa hỗ trợ');
        if (value === '\u2062') return row([]);
        if (value === '\u2063') return symbol(',');
        if (value === '\u2064') return symbol('+');
        return symbol(value);
      }
      case 'mtext': case 'ms':
        return { t: 'textmath', style: 'text', body: { t: 'literal', v: xmlText(node).replace(/\s+/g, ' ').trim() } };
      case 'mspace': case 'mphantom': return row([]);
      case 'mglyph':
        return { t: 'textmath', style: 'text', body: { t: 'literal', v: node.attrs.alt || '' } };
      case 'mfrac': {
        if (/^0(?:\.0+)?(?:px|em|pt)?$/.test(node.attrs.linethickness || '')) fail('Phân số không có gạch/binomial chưa hỗ trợ');
        const [numerator, denominator] = args(2);
        return { t: 'fraction', numerator, denominator };
      }
      case 'msqrt': return { t: 'root', degree: { t: 'number', v: '2' }, body: row(kids.map(parseMathML)) };
      case 'mroot': { const [body, degree] = args(2); return { t: 'root', degree, body }; }
      case 'msup': case 'msub': {
        const [base, value] = args(2);
        return degreeScript({ t: 'script', base, sub: node.name === 'msub' ? value : null, sup: node.name === 'msup' ? value : null });
      }
      case 'msubsup': { const [base, sub, sup] = args(3); return degreeScript({ t: 'script', base, sub, sup }); }
      case 'mmultiscripts': {
        if (!kids.length) incomplete('mmultiscripts trống');
        const base = parseMathML(kids[0]);
        const preParts = [], postParts = [];
        let inPre = false;
        for (let idx = 1; idx < kids.length; idx++) {
          const child = kids[idx];
          if (child.name === 'mprescripts') { inPre = true; continue; }
          if (child.name === 'none') { (inPre ? preParts : postParts).push(null); continue; }
          (inPre ? preParts : postParts).push(parseMathML(child));
        }
        return {
          t: 'multiscript',
          base,
          sub: postParts[0] || null,
          sup: postParts[1] || null,
          presub: preParts[0] || null,
          presup: preParts[1] || null
        };
      }
      case 'mover': case 'munder': {
        const [body, mark] = args(2);
        const kind = { '→': 'vec', '¯': 'bar', '‾': 'bar', '^': 'hat', 'ˆ': 'hat', '˙': 'dot', '¨': 'ddot', '_': 'underline', '~': 'tilde', '˜': 'tilde' }[render(mark)];
        if (kind) return { t: 'accent', kind, body };
        return { t: 'script', base: body, sub: node.name === 'munder' ? mark : null, sup: node.name === 'mover' ? mark : null };
      }
      case 'munderover': { const [base, sub, sup] = args(3); return { t: 'script', base, sub, sup }; }
      case 'mfenced': {
        const separators = node.attrs.separators ?? ',';
        const body = kids.flatMap((kid, i) => i && separators ? [symbol(separators[Math.min(i - 1, separators.length - 1)]), parseMathML(kid)] : [parseMathML(kid)]);
        return fenced(node.attrs.open ?? '(', row(body), node.attrs.close ?? ')');
      }
      case 'mtable': return {
        t: 'table',
        rows: kids.map(tr => {
          if (tr.name !== 'mtr') fail(`Hàng MathML chưa hỗ trợ: ${tr.name}`);
          return elements(tr).map(td => {
            if (td.name !== 'mtd') fail(`Ô MathML chưa hỗ trợ: ${td.name}`);
            return row(elements(td).map(parseMathML));
          });
        })
      };
      default: fail(`Phần tử MathML chưa hỗ trợ: ${node.name}`);
    }
  }

  function render(node) {
    if (!node) return '';
    if (node.t === 'symbol' || node.t === 'number' || node.t === 'function' || node.t === 'literal') return node.v;
    if (node.t === 'row') return node.items.map((item, i) =>
      `${i && item.t === 'number' && node.items[i - 1].t === 'number' ? ' ' : ''}${render(item)}`).join('');
    if (node.t === 'fenced') {
      const delimiter = value => value ? /[{}]/.test(value) ? `\\${value}` : value : '.';
      return `\\left${delimiter(node.open)}${render(node.body)}\\right${delimiter(node.close)}`;
    }
    if (node.t === 'fraction') return `\\frac{${render(node.numerator)}}{${render(node.denominator)}}`;
    if (node.t === 'binom') return `\\binom{${render(node.top)}}{${render(node.bottom)}}`;
    if (node.t === 'script') {
      const sup = render(node.sup);
      if (sup && /^′+$/.test(sup) && !node.sub) return `${render(node.base)}${sup.length === 2 ? '″' : sup.length === 3 ? '‴' : sup}`;
      return `${node.base.t === 'row' ? `{${render(node.base)}}` : render(node.base)}${node.sub ? `_{${render(node.sub)}}` : ''}${node.sup ? `^{${sup}}` : ''}`;
    }
    if (node.t === 'multiscript') {
      const pre = `${node.presub ? `_{${render(node.presub)}}` : ''}${node.presup ? `^{${render(node.presup)}}` : ''}`;
      const post = `${node.sub ? `_{${render(node.sub)}}` : ''}${node.sup ? `^{${render(node.sup)}}` : ''}`;
      return `${pre ? `{}${pre}` : ''}${render(node.base)}${post}`;
    }
    if (node.t === 'root') return `\\sqrt${render(node.degree) === '2' ? '' : `[${render(node.degree)}]`}{${render(node.body)}}`;
    if (node.t === 'accent') return `\\${node.kind}{${render(node.body)}}`;
    if (node.t === 'style') return `\\${node.style}{${render(node.body)}}`;
    if (node.t === 'textmath') return `\\text{${render(node.body)}}`;
    if (node.t === 'table') return `\\begin{matrix}${node.rows.map(r => r.map(render).join('&')).join('\\\\')}\\end{matrix}`;
    fail(`Cấu trúc chưa hỗ trợ: ${node.t}`);
  }

  function validateFences(node) {
    if (!node) return;
    if (node.t === 'row') {
      const stack = [];
      for (const item of node.items) {
        if (item.t === 'symbol' && ['(', '[', '{'].includes(item.v)) stack.push({ open: item.v, separator: false });
        else if (item.t === 'symbol' && [')', ']', '}'].includes(item.v)) {
          const opening = stack.pop();
          if (!opening) incomplete('Ngoặc đóng không có ngoặc mở');
          const expected = { '(': ')', '[': ']', '{': '}' }[opening.open];
          if (expected !== item.v && !(opening.separator && ['(', '['].includes(opening.open) && [')', ']'].includes(item.v))) fail('Ngoặc không khớp');
        } else if (item.t === 'symbol' && [',', ';'].includes(item.v)) {
          if (stack.length) stack.at(-1).separator = true;
        } else validateFences(item);
      }
      if (stack.length) incomplete('Ngoặc công thức chưa đóng');
    } else {
      for (const key of ['base', 'sub', 'sup', 'numerator', 'denominator', 'body', 'degree', 'top', 'bottom', 'presub', 'presup']) {
        if (node[key]) validateFences(node[key]);
      }
      if (node.rows) node.rows.flat().forEach(validateFences);
    }
  }

  function isValidCalendarDate(value) {
    const match = String(value || '').match(/^(\d{1,2})\s*\/\s*(\d{1,2})\s*\/\s*(\d{4})$/);
    if (!match) return false;
    const [day, month, year] = match.slice(1).map(Number);
    if (year < 1 || month < 1 || month > 12) return false;
    const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    return day >= 1 && day <= days[month - 1];
  }

  function isProseWordPair(formula) {
    // English slash-pairs like "a/an", "and/or", "he/she/it", "his/her" or
    // hyphenated multi-letter words like "day-by-day", "well-known", "up-to-date".
    // Keep single-letter arrangements like "c-a-d-b-e" and LaTeX/functions unaffected.
    if (/\\/.test(formula)) return false;
    if (/[A-Za-z]{2,}\s*\/\s*[A-Za-z]|[A-Za-z]\s*\/\s*[A-Za-z]{2,}/.test(formula)) {
      const parts = formula.split(/\s*\/\s*/).map(p => p.trim()).filter(Boolean);
      if (parts.some(p => /^[A-Za-z]{2,}$/.test(p) && !functions.has(p) && !/^[A-Z]{2,3}$/.test(p))) return true;
    }
    if (/[A-Za-z]{2,}\s*[-−–]\s*[A-Za-z]{2,}/.test(formula)) {
      const parts = formula.split(/\s*[-−–]\s*/).map(p => p.trim()).filter(Boolean);
      if (parts.some(p => /^[a-z]{2,}$/.test(p) && !functions.has(p))) return true;
    }
    return false;
  }

  function looksMath(s) {
    if (/^(?:\(\d+\)\s*)?[A-Za-z]\s*=\s*\{[\s\S]*\}$/.test(s)) return true;
    if (isProseWordPair(s)) return false;
    if (/\s/.test(s) && Array.from(s.matchAll(/[A-Za-z]{2,}/g)).some(m => !/^[A-Z]{1,3}$/.test(m[0]) && !functions.has(m[0]) && !s.includes(`\\${m[0]}`))) return false;
    if (/[\p{L}]/u.test(s.replace(/[A-Za-zα-ωΑ-Ωℕℤℚℝℂⁿ]/gu, ''))) return false;
    if (/\\[A-Za-z]+|[≤≥⩽⩾⇒⇔→←∪∩∈∉⊂⊆⊃⊇∞ℕℤℚℝℂ√½⅓⅔¼¾⅕⅖⅗⅘⅙⅚⅛⅜⅝⅞²³⁰¹⁴⁵⁶⁷⁸⁹₀-₉′″‴°∘≈∼≃≅≡∝⊥∥∠△ℏÅ\u20d7\u0304\u0302\u0307\u0308\u0332]/u.test(s)) return true;
    if (!/[\p{L}\p{N}]/u.test(s)) return false;
    return /^[\dA-Za-zα-ωΑ-Ω\s+\-−–=<>^_()[\]{},;.:|/×·⋅*]+$/u.test(s) && !/[A-Za-z]{4,}/.test(s);
  }

  function isProseDate(value, prefix) {
    if (isValidCalendarDate(value)) {
      // Valid calendar dates in plain prose stay text even without an explicit introducer;
      // explicit introducer + invalid date like "Ngày 29/02/2021" stays caught below.
      return true;
    }
    if (!/(?:^|[^\p{L}\p{N}_])(?:ngày|date|dated|on)\s*:?\s*$/iu.test(prefix)) return false;
    return isValidCalendarDate(value);
  }

  function canParsePlainSafely(candidate) {
    try {
      const ast = parseLatex(candidate, true);
      validateFences(ast);
      return true;
    } catch (_error) {
      return false;
    }
  }

  function splitPlain(value, segments, prose = false) {
    const decoded = decode(value);
    const s = decoded.trim();
    if (!s) return;
    if (/^\s*\n/.test(decoded)) segments.push({ format: 'text', raw: '\n' });
    const pattern = /\$\$([\s\S]*?)\$\$|\$([^$]*?)\$|\\\(([\s\S]*?)\\\)|\\\[([\s\S]*?)\\\]/g;
    let end = 0, found = false, lineHasMath = false;
    for (const m of s.matchAll(pattern)) {
      found = true;
      const prefix = s.slice(end, m.index);
      const raw = m[1] ?? m[2] ?? m[3] ?? m[4];
      if (/\r?\n/.test(prefix)) lineHasMath = false;
      if (!lineHasMath && /(?:^|\n)\s*\d+\s*$/.test(prefix) && raw.trim() === ')') {
        splitPlain(prefix + ')', segments, prose);
      } else if (!lineHasMath && /(?:^|\n)\s*$/.test(prefix) && /^\s*\d+\s*\)\s*$/.test(raw) && s.slice(m.index + m[0].length).trim()) {
        splitPlain(prefix + raw.trim(), segments, prose);
      } else {
        splitPlain(prefix, segments, true);
        segments.push({ format: 'latex', raw });
        lineHasMath = true;
      }
      end = m.index + m[0].length;
    }
    if (found) { splitPlain(s.slice(end), segments, true); return; }

    // Unclosed delimiter check: avoid crashing on currency like "$100" in English/Vietnamese prose.
    if (/\\[()[\]]/.test(s)) incomplete('Delimiter công thức chưa đóng');
    if (/\$/.test(s)) {
      const currencyOnly = /^\$?\s*\d+(?:[.,]\d+)?(?:\s*(?:k|m|b|million|billion|thousand|usd|vnd|đ|\.|,|;|:|\)|!|\?|$))?/i.test(s.slice(s.indexOf('$')));
      if (!currencyOnly || (s.match(/\$/g) || []).length > 1) {
        incomplete('Delimiter công thức chưa đóng');
      }
    }

    const lines = s.split(/\r?\n/);
    if (lines.length > 1 && lines.slice(1).some(line => /^\s*(\d+|[A-Za-z])\s*\)(?=\s|$)/.test(line))) {
      lines.forEach((line, index) => {
        if (index) segments.push({ format: 'text', raw: '\n' });
        splitPlain(line, segments, prose);
      });
      return;
    }

    const marker = s.match(/^(\d+|[A-Za-z])\s*\)(?=\s|$)/);
    if (marker) {
      segments.push({ format: 'text', raw: `${marker[1]})` });
      splitPlain(s.slice(marker[0].length), segments, prose);
      return;
    }

    const bare = /\\right\s*\.$/.test(s) ? s : s.replace(/[.]$/, '');
    const explicitPlainMath = !isValidCalendarDate(bare) && (/^\d+\s*\/\s*\d+\s*(?:\/|\^)/.test(bare) || /\\[A-Za-z]+/.test(bare));
    const hasProseContext = prose || /\s/.test(bare) && Array.from(bare.matchAll(/\p{L}{2,}/gu)).some(m => !functions.has(m[0]) && !/^[A-Z]{1,3}$/.test(m[0]));
    // A lone short lowercase word ("def", "sub") carries no math structure:
    // as a plain segment it canonicalizes to per-letter symbols while the
    // same word from rendered DOM/HTML canonicalizes to a word token, which
    // made API-sourced choices mismatch the live guard. Keep it text.
    const bareLowerWord = /^[a-z]{2,}$/.test(bare) && !functions.has(bare);
    if (!isValidCalendarDate(bare) && bare && looksMath(bare) && !bareLowerWord && !(prose && /^[A-Za-z]{2,}$/.test(bare) && !/^[A-Z]{1,3}$/.test(bare))
        && (explicitPlainMath || !hasProseContext || canParsePlainSafely(bare))) {
      segments.push({ format: 'plain', raw: bare });
      if (bare !== s) segments.push({ format: 'text', raw: '.' });
    } else {
      const chunk = '[A-Za-zα-ωΑ-Ω\\dℕℤℚℝℂⁿ⁰¹²³⁴⁵⁶⁷⁸⁹₀-₉′″‴+\\-−=<>≤≥⩽⩾⇒⇔→←^_()[\\]{},;:|/×·⋅*√½⅓⅔¼¾.]+';
      const inline = new RegExp(`${chunk}(?:\\s*[+\\-−=<>≤≥⩽⩾⇒⇔→←/×·⋅*]\\s*${chunk})*`, 'gu');
      let offset = 0;
      for (const match of s.matchAll(inline)) {
        if (/\p{L}/u.test(s[match.index - 1] || '') || /\p{L}/u.test(s[match.index + match[0].length] || '')) continue;
        const formula = match[0].replace(/[.,]$/, '');
        if (isProseDate(formula, s.slice(0, match.index))) continue;
        if (!looksMath(formula) || !/[=<>≤≥⩽⩾⇒⇔→←+\-−/^_√²³⁰¹⁴⁵⁶⁷⁸⁹₀-₉′″‴;]|^\([\d,]+\)$/u.test(formula)) continue;
        const explicitMathCandidate = /^\d+\s*\/\s*\d+\s*(?:\/|\^)/.test(formula);
        if (!explicitMathCandidate && !canParsePlainSafely(formula)) continue;
        if (match.index > offset) segments.push({ format: 'text', raw: s.slice(offset, match.index) });
        segments.push({ format: 'plain', raw: formula });
        offset = match.index + formula.length;
      }
      if (offset < s.length) segments.push({ format: 'text', raw: s.slice(offset) });
    }
  }

  function readContent(input) {
    const segments = [];
    let source = '';
    try {
      if (input?.kind === 'canonical-math-content') return readContent(input.content);
      if (input && typeof input === 'object' && Array.isArray(input.segments)) {
        if (input.version !== 1) fail('Phiên bản math_content chưa hỗ trợ');
        const error = input.error || (input.status && input.status !== 'ok' ? { status: input.status, reason: input.reason } : null);
        if (error && !['unsupported', 'incomplete'].includes(error.status)) fail('Trạng thái math_content không hợp lệ');
        return { ...input, ...(error ? { error } : {}), status: 'ok', version: 1, segments: rejoinSplitEntities(input.segments.map(s => ({ ...s }))) };
      }
      if (input && typeof input === 'object' && typeof input.outerHTML !== 'string') fail('Đối tượng nội dung công thức không hợp lệ');
      source = input?.outerHTML ?? String(input ?? '');
      if (/<(?:math\b|mjx-|[A-Za-z][\w:-]*(?:\s|>))/i.test(source)) {
        const tree = markup(source, true);
        const proseDocument = /<(?:p|div|li|br|table|tr|td|th)\b/i.test(source);
        let pending = '', lineHasMath = false;
        const append = value => {
          pending += value;
          if (/\r?\n/.test(value)) lineHasMath = false;
        };
        const flush = () => { splitPlain(pending, segments, proseDocument); pending = ''; };
        const emitMath = (format, raw, node) => {
          const marker = !lineHasMath && pending.match(/(?:^|\n)\s*\d+\s*$/);
          let closingLabel = format === 'latex' && raw.trim() === ')';
          if (marker && format === 'mathml') {
            try {
              const body = parseMathML(node);
              closingLabel = body.t === 'symbol' && body.v === ')'
                || body.t === 'row' && body.items.length === 1 && body.items[0].t === 'symbol' && body.items[0].v === ')';
            } catch (_error) { /* Unknown markup stays in the source. */ }
          }
          if (marker && closingLabel) {
            append(')');
            return;
          }
          if (proseDocument && !lineHasMath && /(?:^|\n)\s*$/.test(pending)) {
            const label = (format === 'latex' ? raw : xmlText(node)).trim().match(/^(\d+)\s*\)$/);
            if (label) {
              try {
                const body = format === 'latex' ? parseLatex(raw) : parseMathML(node);
                if (body.t === 'row' && body.items.length === 2 && body.items[0].t === 'number'
                    && body.items[0].v === label[1] && body.items[1].t === 'symbol' && body.items[1].v === ')') {
                  append(`${label[1]})`);
                  return;
                }
              } catch (_error) { /* Preserve the original formula below. */ }
            }
          }
          flush();
          segments.push({ format, raw });
          lineHasMath = true;
        };
        const walk = (node, inAnswerArea = false, siblings = null, siblingIndex = -1) => {
          if (typeof node === 'string') { append(node); return; }
          const classes = (node.attrs.class || '').split(/\s+/);
          const answerArea = inAnswerArea || classes.includes('answer-input');
          if (['input', 'textarea', 'select', 'button'].includes(node.name)
              || answerArea && classes.some(name => /^ans-span(?:-[\w-]+)?$/.test(name))) return;
          if (node.name === 'script' && /^math\/tex/.test(node.attrs.type || '')) {
            emitMath('latex', xmlText(node));
            return;
          }
          if (['svg', 'script', 'style', 'annotation', 'annotation-xml', 'audio', 'video'].includes(node.name)) return;
          if (node.name === 'math') {
            const annotation = (function find(n) {
              if (typeof n === 'string') return null;
              if (n.name === 'annotation' && /^(?:application\/(?:x-)?tex|text\/tex)$/i.test(n.attrs.encoding || '')) return n;
              return n.nodes.map(find).find(Boolean);
            })(node);
            if (annotation && xmlText(annotation).trim()) emitMath('latex', xmlText(annotation), node);
            else emitMath('mathml', xmlSource(node), node);
            return;
          }
          if (node.name === 'mjx-container') {
            const findMath = n => typeof n === 'string' ? null : n.name === 'math' ? n : n.nodes.map(findMath).find(Boolean);
            const mathNode = findMath(node);
            if (node.attrs['data-latex']) emitMath('latex', node.attrs['data-latex']);
            else if (mathNode) walk(mathNode, answerArea);
            else incomplete('MathJax chưa render: chưa có MathML/LaTeX gốc');
            return;
          }
          if (node.name === 'sup' && /^[0o°]$/.test(xmlText(node).trim())) {
            const nextSibling = siblings?.[siblingIndex + 1];
            if (typeof nextSibling === 'string' && /^[CF](?![A-Za-z])/.test(nextSibling)) {
              append('°');
              return;
            }
          }
          if (['table', 'tr'].includes(node.name)) {
            flush();
            append('\n');
            let cellSeen = false;
            node.nodes.forEach((child, index) => {
              if (typeof child !== 'string' && ['td', 'th'].includes(child.name)) {
                if (cellSeen) {
                  flush();
                  segments.push({ format: 'text', raw: '|' });
                }
                cellSeen = true;
              }
              walk(child, answerArea, node.nodes, index);
            });
            flush();
            append('\n');
            return;
          }
          if (['td', 'th'].includes(node.name)) {
            node.nodes.forEach((child, index) => walk(child, answerArea, node.nodes, index));
            flush();
            return;
          }
          if (['p', 'div', 'br', 'li'].includes(node.name)) append('\n');
          node.nodes.forEach((child, index) => walk(child, answerArea, node.nodes, index));
          if (['p', 'div', 'li'].includes(node.name)) append('\n');
        };
        walk(tree);
        flush();
      } else {
        splitPlain(source, segments);
      }
      return { status: 'ok', version: 1, segments: rejoinSplitEntities(segments) };
    } catch (e) {
      return { status: e.status || 'unsupported', reason: e.message, version: 1, segments, source };
    }
  }

  function metadata(input, origin = 'source') {
    const c = readContent(input);
    return c.status === 'ok'
      ? { version: 1, origin, segments: c.segments, ...(c.error ? { error: c.error } : {}) }
      : { version: 1, origin, segments: c.segments || [], source: c.source, error: { status: c.status, reason: c.reason } };
  }

  function combine(...inputs) {
    const contents = inputs.map(input => typeof input === 'object' && input?.segments ? input : metadata(input));
    const error = contents.find(c => c.error)?.error;
    return { version: 1, origin: 'source', segments: contents.flatMap(c => c.segments), ...(error ? { error } : {}) };
  }

  function exactSourceMatch(left, right) {
    const a = readContent(left), b = readContent(right);
    if (a.status !== 'ok' || b.status !== 'ok' || a.error || b.error || !a.segments.length || !b.segments.length) return false;
    return JSON.stringify(a.segments.map(s => [s.format, String(s.raw).replace(/\r\n?/g, '\n')]))
      === JSON.stringify(b.segments.map(s => [s.format, String(s.raw).replace(/\r\n?/g, '\n')]));
  }

  function sourceDifference(left, right) {
    const a = readContent(left).segments || [], b = readContent(right).segments || [];
    for (let index = 0; index < Math.max(a.length, b.length); index++) {
      if (a[index]?.format === b[index]?.format && a[index]?.raw === b[index]?.raw) continue;
      const x = String(a[index]?.raw || ''), y = String(b[index]?.raw || '');
      let offset = 0;
      while (offset < Math.min(x.length, y.length) && x[offset] === y[offset]) offset++;
      return {
        index,
        sourceOffset: offset,
        format: a[index]?.format || b[index]?.format || null,
        leftText: x.slice(offset, offset + 100) || '(hết nguồn)',
        rightText: y.slice(offset, offset + 100) || '(hết nguồn)'
      };
    }
    return null;
  }

  function toPromptContent(input, options = {}, compareFn = null) {
    const content = readContent(input);
    const diagnostics = [];
    if (content.status !== 'ok' || content.error) {
      const problem = content.error || content;
      return {
        ok: false,
        status: problem.status,
        text: '',
        segments: content.segments || [],
        diagnostics: [{ phase: 'scrape', status: problem.status, reason: problem.reason }]
      };
    }
    if (!content.segments.some(segment => String(segment.raw || '').trim())) {
      return {
        ok: false,
        status: 'incomplete',
        text: '',
        segments: content.segments,
        diagnostics: [{ phase: 'scrape', status: 'incomplete', reason: 'Nguồn câu hỏi hoặc lựa chọn trống' }]
      };
    }
    const pieces = content.segments.map((segment, index) => {
      const raw = String(segment.raw ?? '');
      if (segment.format === 'text' || segment.format === 'plain') {
        if (segment.format === 'plain') {
          try {
            const ast = parseLatex(raw.trim().replace(/^(\d+),(\d+)$/, '$1.$2'), true);
            validateFences(ast);
          } catch (e) {
            diagnostics.push({ phase: 'parse', index, format: 'plain', status: e.status || 'unsupported', reason: e.message });
          }
        }
        return decode(raw);
      }
      if (segment.format === 'latex') {
        try {
          const body = parseLatex(raw);
          validateFences(body);
          if (options.display) return render(body);
        } catch (e) {
          diagnostics.push({ phase: 'parse', index, format: 'latex', status: e.status || 'unsupported', reason: e.message });
        }
        return options.display ? raw : `\\(${raw}\\)`;
      }
      if (segment.format === 'mathml') {
        try {
          const tree = markup(raw), nodes = elements(tree);
          if (nodes.length !== 1) incomplete('Nguồn MathML không đầy đủ');
          const body = parseMathML(nodes[0]);
          validateFences(body);
          if (options.display) return render(body);
          const latexTree = value => {
            if (Array.isArray(value)) return value.map(latexTree);
            if (!value || typeof value !== 'object') return value;
            const copied = Object.fromEntries(Object.entries(value).map(([key, child]) => [key, latexTree(child)]));
            if (copied.t === 'symbol' && /^[{}%#&$_]$/.test(copied.v)) copied.v = `\\${copied.v}`;
            if (copied.t === 'function' && /^[a-z]+$/.test(copied.v)) copied.v = `\\${copied.v} `;
            return copied;
          };
          const latex = render(latexTree(body));
          const converted = { version: 1, segments: [{ format: 'latex', raw: latex }] };
          if (typeof compareFn === 'function') {
            if (compareFn({ version: 1, segments: [segment] }, converted).status !== 'equal') {
              fail('Chuyển MathML sang LaTeX chưa bảo toàn cấu trúc; giữ nguồn MathML');
            }
          } else {
            const parsedBack = parseLatex(latex);
            validateFences(parsedBack);
          }
          return `\\(${latex}\\)`;
        } catch (e) {
          diagnostics.push({ phase: 'parse', index, format: 'mathml', status: e.status || 'unsupported', reason: e.message });
          return options.display ? `[MathML] ${raw} [/MathML]` : `\n[MathML]\n${raw}\n[/MathML]\n`;
        }
      }
      diagnostics.push({ phase: 'parse', index, format: segment.format, status: 'unsupported', reason: 'Định dạng nguồn chưa hỗ trợ' });
      return '';
    });
    if (diagnostics.some(issue => issue.format && !['text', 'plain', 'latex', 'mathml'].includes(issue.format))) {
      return { ok: false, status: 'unsupported', text: '', segments: content.segments, diagnostics };
    }
    const textValue = pieces.join(' ').replace(/ +([.,;:])/g, '$1').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim();
    return { ok: !!textValue, status: textValue ? 'ok' : 'incomplete', text: textValue, segments: content.segments, diagnostics };
  }

  function text(input) {
    return toPromptContent(input, { display: true }).text.replace(/ +([.,;])/g, '$1').replace(/[ \t]+/g, ' ').trim();
  }

  function inspectPromptSources(questions) {
    const issues = [], warnings = [];
    for (const q of questions) {
      const choices = q.choices || [];
      if (!['SHORT', 'ESSAY'].includes(q.answerType) && choices.length < Math.max(2, q.expectedChoiceCount || 0)) {
        issues.push({
          number: q.number,
          id: q.sourceId || null,
          phase: 'scrape',
          origin: q.origin || null,
          status: 'incomplete',
          code: 'SCRAPE_INCOMPLETE',
          reason: q.readError || 'thiếu phương án: chưa đọc đủ phương án.',
          source: []
        });
      }
      for (const [source, label, images] of [[q.math_content?.question || q.prompt, null, []],
        ...choices.map(c => [c.math_content || c.text, c.label, c.images || []])]) {
        const result = toPromptContent(source);
        for (const diagnostic of result.diagnostics) {
          if (!result.ok && images.length) continue;
          const value = {
            number: q.number,
            id: q.sourceId || null,
            label,
            phase: diagnostic.phase,
            origin: q.origin || source?.origin || null,
            format: diagnostic.format || null,
            status: diagnostic.status,
            code: result.ok ? 'UNSUPPORTED_SYNTAX' : /render/.test(diagnostic.reason || '') ? 'NOT_RENDERED' : 'SCRAPE_INCOMPLETE',
            reason: diagnostic.reason,
            source: result.segments.map(s => ({ format: s.format, raw: String(s.raw).slice(0, 8192) }))
          };
          (result.ok ? warnings : issues).push(value);
        }
      }
    }
    if (!questions.length) {
      issues.push({
        number: null,
        id: null,
        phase: 'scrape',
        status: 'incomplete',
        code: 'SCRAPE_INCOMPLETE',
        reason: 'Chưa đọc được đề.',
        source: []
      });
    }
    return { version: 1, ok: !issues.length, count: questions.length, issues, warnings, mappings: [] };
  }

  // Shared API Question Parsing (used by both content.js and cli/bulk-runner.js)
  function localizedQuestionData(question) {
    if (!question || typeof question !== 'object') return {};
    const language = question.currentLang || question.currentLanguage || 'vi';
    const languages = question.languagesData || question.languageData || {};
    return languages[language] || languages.vi || Object.values(languages)[0] || {};
  }

  // maxScore may arrive as a number, a numeric string ("0.5" / "0,5"), on the
  // question itself, on its localized payload, or on the wrapping item.
  function coerceMaxScore(...sources) {
    const fields = ['maxScore', 'max_score', 'scoreMax', 'pointMax'];
    for (const source of sources) {
      if (!source || typeof source !== 'object') continue;
      for (const field of fields) {
        const raw = source[field];
        if (raw === undefined || raw === null || raw === '') continue;
        const value = typeof raw === 'string' ? Number(raw.trim().replace(',', '.')) : Number(raw);
        if (Number.isFinite(value) && value >= 0) return value;
      }
    }
    return undefined;
  }

  function normalizeApiQuestion(question, fallbackNumber, materialPrompt = '', materialImages = [], parent = null, materialAudios = []) {
    if (!question || typeof question !== 'object') return null;
    const localized = localizedQuestionData(question);
    const promptSource = localized.content || localized.question || question.content || question.question || question.contentHtml || '';
    const prompt = text(promptSource);
    // typeAnswer 5 (template 23) is the fill-in/short-answer type; its payload
    // carries a single placeholder option with no content.
    const typeAnswerNumber = Number(question.typeAnswer);
    const isTrueFalse = typeAnswerNumber === 1;
    const isShortAnswer = typeAnswerNumber === 2 || typeAnswerNumber === 5;
    const optionSource = isShortAnswer ? []
      : Array.isArray(localized.options) && localized.options.length
        ? localized.options
        : Array.isArray(question.options) ? question.options : [];
    const choices = optionSource.map((option, optionIndex) => {
      option = option || {};
      const localizedOption = localizedQuestionData({ ...option, currentLang: question.currentLang || question.currentLanguage || 'vi' });
      const source = typeof option === 'string'
        ? (/^(?:[a-f0-9]{24}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/i.test(option) ? '' : option)
        : localizedOption.content || localizedOption.text || option.content || option.contentHtml || option.text || option.value || '';
      return {
        label: String.fromCharCode((isTrueFalse ? 97 : 65) + optionIndex),
        idOption: option.idOption,
        text: text(source),
        math_content: metadata(source),
        images: domUtils.uniqueImages(domUtils.imagesFromHtml(source))
      };
    });
    const fullPrompt = materialPrompt
      ? domUtils.cleanText(`[Đoạn tư liệu: ${text(materialPrompt)}]\n${prompt}`)
      : prompt;
    const number = Number(question.stepIndex) >= 0 ? Number(question.stepIndex) + 1 : fallbackNumber;
    const images = domUtils.uniqueImages([
      ...materialImages,
      ...choices.flatMap(choice => choice.images),
      ...domUtils.imagesFromHtml(
        localized.content,
        localized.question,
        question.content,
        question.question,
        question.contentHtml,
        optionSource.map(option => option.content || option.text || option.value)
      )
    ]);
    const audios = domUtils.uniqueAudios([
      ...materialAudios,
      ...domUtils.audioFromValue(question.urlMedia),
      ...domUtils.audioFromValue(localized.urlMedia),
      ...domUtils.audioFromValue(localized.mediaUrl),
      ...domUtils.audiosFromHtml(
        localized.content,
        localized.question,
        question.content,
        question.question,
        question.contentHtml,
        question.optionsHtml,
        optionSource.map(option => option?.content || option?.contentHtml || option?.text || option?.value || '')
      )
    ]);
    return {
      number,
      origin: 'api',
      stepId: question.stepId,
      sourceId: question.numberQuestion ? String(question.numberQuestion) : null,
      typeAnswer: question.typeAnswer ?? 0,
      answerType: isTrueFalse ? 'TF' : isShortAnswer ? 'SHORT' : 'MCQ',
      ...(coerceMaxScore(question, localized, parent, parent?.dataStandard, parent?.dataMaterial) !== undefined
        ? { maxScore: coerceMaxScore(question, localized, parent, parent?.dataStandard, parent?.dataMaterial) } : {}),
      prompt: fullPrompt,
      math_content: {
        version: 1,
        question: materialPrompt ? combine('[Đoạn tư liệu:', materialPrompt, ']', promptSource) : metadata(promptSource)
      },
      choices,
      expectedChoiceCount: optionSource.length,
      images,
      audios,
      raw: question
    };
  }

  function parseApiQuestions(rawItems) {
    if (!Array.isArray(rawItems) || !rawItems.length) return [];
    const list = [];
    let qIndex = 1;
    for (const item of rawItems) {
      const materialQuestions = item?.dataMaterial?.datas || item?.dataMaterial?.data;
      if (item?.dataMaterial && Array.isArray(materialQuestions) && materialQuestions.length > 0) {
        const materialHtml = item.dataMaterial.contentHtml || item.dataMaterial.content || '';
        const materialImages = domUtils.imagesFromHtml(materialHtml);
        const materialAudios = domUtils.uniqueAudios([
          ...domUtils.audiosFromHtml(materialHtml),
          ...domUtils.audioFromValue(item.dataMaterial.urlMedia),
          ...domUtils.audioFromValue(item.dataMaterial.mediaUrl)
        ]);
        for (const sub of materialQuestions) {
          const normalized = normalizeApiQuestion(sub, qIndex, materialHtml, materialImages, item, materialAudios);
          if (normalized) list.push(normalized);
          qIndex++;
        }
      } else if (item?.dataStandard) {
        const normalized = normalizeApiQuestion(item.dataStandard, qIndex, '', [], item);
        if (normalized) list.push(normalized);
        qIndex++;
      }
    }
    return list.sort((a, b) => a.number - b.number);
  }

  function apiQuestionCount(rawItems) {
    return (rawItems || []).reduce((count, item) => {
      const children = item?.dataMaterial?.datas || item?.dataMaterial?.data;
      if (item?.dataMaterial && Array.isArray(children) && children.length) return count + children.length;
      return count + (item?.dataStandard ? 1 : 0);
    }, 0);
  }

  return {
    ReadError,
    fail,
    incomplete,
    aliases,
    functions,
    symbol,
    row,
    degreeScript,
    latexDegrees,
    fenced,
    decode,
    tokenize,
    parseLatex,
    markup,
    xmlText,
    elements,
    xmlSource,
    parseMathML,
    render,
    validateFences,
    readContent,
    metadata,
    combine,
    exactSourceMatch,
    sourceDifference,
    toPromptContent,
    text,
    inspectPromptSources,
    localizedQuestionData,
    coerceMaxScore,
    normalizeApiQuestion,
    parseApiQuestions,
    apiQuestionCount
  };
});
