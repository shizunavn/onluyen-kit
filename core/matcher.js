(function (root, factory) {
  const mod = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = mod;
  else {
    root.OnluyenKit = root.OnluyenKit || {};
    root.OnluyenKit.matcher = mod;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  'use strict';

  const extract = typeof require === 'function'
    ? require('./content-extract')
    : root.OnluyenKit?.contentExtract;

  const {
    readContent,
    parseLatex,
    parseMathML,
    markup,
    elements,
    render,
    validateFences,
    decode,
    symbol,
    row,
    exactSourceMatch,
    sourceDifference,
    toPromptContent: baseToPromptContent
  } = extract;

  function proseTokens(value) {
    return Array.from(value.matchAll(/[\p{L}\p{M}]+|\d+(?:\.\d+)?|[^\s]/gu), match => {
      const atom = match[0];
      if (/^\d+(?:\.\d+)?$/.test(atom)) return [{ t: 'number', v: atom }];
      if (/^[A-Za-zα-ωΑ-ΩµμΩΩ]$/.test(atom) || /^[A-Z]{1,3}$/.test(atom)) return Array.from(atom, c => mathTokens(symbol(c))).flat();
      if (/^[µμΩΩ][A-Za-z]{1,3}$/.test(atom)) return Array.from(atom, c => mathTokens(symbol(c))).flat();
      if (/^[\p{L}\p{M}]+$/u.test(atom)) return [{ t: 'word', v: atom }];
      return [symbol(atom)];
    }).flat();
  }

  function mathTokens(node) {
    if (!node) return [];
    if (node.t === 'row') return node.items.flatMap(mathTokens);
    if (node.t === 'number' || node.t === 'symbol') return [node];
    return [{ t: 'structure', body: node }];
  }

  function canonicalize(input) {
    const content = readContent(input);
    if (content.status !== 'ok') return content;
    if (content.error) return { ...content.error, content };
    try {
      const mapped = content.segments.flatMap(segment => {
        if (segment.format === 'text') {
          const value = decode(segment.raw).normalize('NFC').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\p{L}+/gu, word => {
            if (/^[A-Z]{1,3}$/.test(word) || /^[α-ωΑ-ΩµμΩΩ]$/.test(word) || /^[µμΩΩ][A-Z]{1,3}$/.test(word)) return word;
            const lower = word.toLocaleLowerCase('vi');
            return lower === 'toạ' ? 'tọa' : lower;
          }).replace(/\s+/g, ' ').trim();
          const parts = [];
          let offset = 0;
          for (const match of value.matchAll(/(?<![\p{L}\p{N}_])[A-Z]{1,3}(?![\p{L}\p{N}_])/gu)) {
            if (match.index > offset) parts.push({ t: 'text', v: value.slice(offset, match.index).trim() });
            parts.push({ t: 'math', body: parseLatex(match[0], true) });
            offset = match.index + match[0].length;
          }
          if (offset < value.length) parts.push({ t: 'text', v: value.slice(offset).trim() });
          return parts;
        }
        if (segment.format === 'latex' || segment.format === 'plain') {
          const raw = segment.raw.trim().replace(/^(\d+),(\d+)$/, '$1.$2');
          return { t: 'math', body: parseLatex(raw, segment.format === 'plain') };
        }
        if (segment.format === 'mathml') {
          const tree = markup(segment.raw);
          if (elements(tree).length !== 1) extract.incomplete('Nguồn MathML không đầy đủ');
          return { t: 'math', body: parseMathML(elements(tree)[0]) };
        }
        extract.fail(`Định dạng chưa hỗ trợ: ${segment.format}`);
      }).filter(p => p.t !== 'text' || p.v);

      const parts = [];
      for (const part of mapped) {
        const previous = parts.at(-1);
        if (previous?.t === 'math' && part.t === 'math') previous.body = row([previous.body, part.body]);
        else parts.push(part);
      }
      for (const part of parts) if (part.t === 'math') validateFences(part.body);
      const tokens = parts.flatMap(part => part.t === 'text' ? proseTokens(part.v) : mathTokens(part.body));
      if (tokens.at(-1)?.t === 'symbol' && tokens.at(-1).v === '.') tokens.pop();
      return {
        kind: 'canonical-math-content',
        canonicalVersion: 2,
        status: 'ok',
        key: tokens.length ? JSON.stringify(tokens) : '',
        tokens,
        parts,
        content
      };
    } catch (e) {
      return { status: e.status || 'unsupported', reason: e.message, content };
    }
  }

  function compare(left, right) {
    const a = canonicalize(left), b = canonicalize(right);
    if (a.status !== 'ok' || b.status !== 'ok') {
      const bad = a.status !== 'ok' ? a : b;
      return { status: bad.status, code: bad.status === 'incomplete' ? 'INCOMPLETE_SOURCE' : 'UNSUPPORTED_SYNTAX', reason: bad.reason };
    }
    if (a.key === b.key) return { status: 'equal', code: 'MATCH', reason: '' };
    let differenceIndex = 0;
    while (JSON.stringify(a.tokens[differenceIndex]) === JSON.stringify(b.tokens[differenceIndex])) differenceIndex++;
    const describe = token => token ? token.v ?? render(token.body) : '(hết nội dung)';
    return {
      status: 'different',
      code: 'CONTENT_DIFFERENT',
      reason: 'Nội dung/cấu trúc công thức khác nhau',
      diagnostic: {
        index: differenceIndex,
        left: a.tokens[differenceIndex] ?? null,
        right: b.tokens[differenceIndex] ?? null,
        leftText: describe(a.tokens[differenceIndex]),
        rightText: describe(b.tokens[differenceIndex])
      }
    };
  }

  function toPromptContent(input, options = {}) {
    return baseToPromptContent(input, options, compare);
  }

  function softNormalizeTokens(tokens) {
    const out = [];
    let parenDepth = 0;
    for (let i = 0; i < tokens.length; i++) {
      const cur = tokens[i];
      if (cur.t === 'symbol' && (cur.v === '(' || cur.v === '[')) parenDepth++;
      if (cur.t === 'symbol' && (cur.v === ')' || cur.v === ']')) parenDepth = Math.max(0, parenDepth - 1);

      // Merge decimal comma 0,5 -> 0.5 outside parenthesized tuples/intervals
      if (parenDepth === 0 && cur.t === 'number' && !cur.v.includes('.')
          && tokens[i + 1]?.t === 'symbol' && tokens[i + 1].v === ','
          && tokens[i + 2]?.t === 'number' && !tokens[i + 2].v.includes('.')
          && !(tokens[i - 1]?.t === 'symbol' && tokens[i - 1].v === ',')
          && !(tokens[i + 3]?.t === 'symbol' && tokens[i + 3].v === ',')) {
        out.push({ t: 'number', v: `${cur.v}.${tokens[i + 2].v}` });
        i += 2;
        continue;
      }
      if (cur.t === 'symbol' && cur.v === '×') {
        out.push({ t: 'symbol', v: '·' });
        continue;
      }
      if (cur.t === 'structure' && cur.body?.t === 'textmath') {
        const words = proseTokens(String(cur.body.body?.v || ''));
        out.push(...words);
        continue;
      }
      out.push(cur);
    }
    return out;
  }

  function softCompare(left, right) {
    const exact = compare(left, right);
    if (exact.status === 'equal') return exact;
    const a = canonicalize(left), b = canonicalize(right);
    if (a.status !== 'ok' || b.status !== 'ok') return exact;
    const softA = softNormalizeTokens(a.tokens);
    const softB = softNormalizeTokens(b.tokens);
    if (JSON.stringify(softA) === JSON.stringify(softB)) {
      return { status: 'equal', code: 'SOFT_MATCH', reason: '' };
    }
    return exact;
  }

  function extractBagOfTokens(input) {
    const c = canonicalize(input);
    if (c.status === 'ok' && c.tokens.length) {
      return softNormalizeTokens(c.tokens).map(tok => {
        if (tok.t === 'number' || tok.t === 'word' || tok.t === 'symbol') return `${tok.t}:${tok.v}`;
        return `str:${render(tok.body)}`;
      });
    }
    const readable = toPromptContent(input, { display: true }).text || (typeof input === 'string' ? input : '');
    const cleaned = decode(readable)
      .normalize('NFC')
      .replace(/\[\/?MathML\]/g, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\\(?:left|right|displaystyle|textstyle|mathrm|text|textbf|textit)\b/g, ' ')
      .replace(/[{}]/g, ' ')
      .replace(/(\d+),(\d+)/g, '$1.$2')
      .replace(/[−–﹣－]/g, '-')
      .replace(/[×⋅]/g, '·');
    return Array.from(cleaned.matchAll(/\\[A-Za-z]+|\d+(?:\.\d+)?|[\p{L}\p{M}]+|[+\-*/=<>≤≥≠≈°^_]/gu), m => {
      const v = m[0];
      if (/^\d/.test(v)) return `number:${v}`;
      if (/^[+\-*/=<>≤≥≠≈°^_]$/.test(v)) return `symbol:${v}`;
      return `word:${v.toLowerCase()}`;
    });
  }

  function similarityScore(left, right) {
    const a = extractBagOfTokens(left);
    const b = extractBagOfTokens(right);
    if (!a.length || !b.length) return 0;
    // Reject immediately if numeric sets or key sign/comparison operators contradict
    const numsA = a.filter(t => t.startsWith('number:')).sort().join('|');
    const numsB = b.filter(t => t.startsWith('number:')).sort().join('|');
    if ((numsA || numsB) && numsA !== numsB) return 0;
    const opsA = a.filter(t => /^symbol:[+\-=<>≤≥≠]$/.test(t)).sort().join('|');
    const opsB = b.filter(t => /^symbol:[+\-=<>≤≥≠]$/.test(t)).sort().join('|');
    if (opsA !== opsB) return 0;

    const countsB = new Map();
    for (const tok of b) countsB.set(tok, (countsB.get(tok) || 0) + 1);
    let overlap = 0;
    for (const tok of a) {
      const rem = countsB.get(tok) || 0;
      if (rem > 0) {
        overlap++;
        countsB.set(tok, rem - 1);
      }
    }
    return (2 * overlap) / (a.length + b.length);
  }

  function sourceFingerprint(input) {
    const canonical = canonicalize(input);
    if (canonical.status === 'ok') return JSON.stringify(['canonical', canonical.key]);
    const content = readContent(input);
    return JSON.stringify([
      'source',
      content.status,
      content.error?.status || '',
      (content.segments || [])
        .map(segment => [
          segment.format,
          segment.format === 'text'
            ? String(segment.raw).replace(/\s+/g, ' ').trim()
            : String(segment.raw).replace(/\r\n?/g, '\n')
        ])
        .filter(([format, raw]) => format !== 'text' || raw),
      content.status !== 'ok' || content.error ? content.source || '' : ''
    ]);
  }

  function signature(questions) {
    return JSON.stringify(questions.map(q => ({
      number: q.number,
      id: q.sourceId || null,
      type: q.answerType,
      prompt: sourceFingerprint(q.math_content?.question || q.prompt),
      choices: (q.choices || []).map(c => ({
        label: c.label,
        id: c.idOption ?? null,
        key: sourceFingerprint(c.math_content || c.text),
        images: (c.images || []).map(i => typeof i === 'string' ? i : i.src)
      }))
    })));
  }

  function hasSourceContent(value) {
    if (value === null || value === undefined || value === '') return false;
    if (typeof value === 'string') return value.trim().length > 0;
    if (typeof value === 'object') {
      if (value.error || (value.status && value.status !== 'ok')) return true;
      if (Array.isArray(value.segments)) {
        return value.segments.some(seg => seg && (seg.format !== 'text' || String(seg.raw || '').trim().length > 0));
      }
    }
    return true;
  }

  function normalizeDisplayFallback(value) {
    return String(value || '')
      .normalize('NFC')
      .replace(/\s+/g, ' ')
      .replace(/\s*([.,;:])/g, '$1')
      .replace(/\.$/, '')
      .trim();
  }

  function matchesDisplayFallback(choices, source, suppliedText, choice) {
    if (!hasSourceContent(source) || typeof suppliedText !== 'string') return false;
    const expected = normalizeDisplayFallback(suppliedText);
    if (!expected) return false;
    const sourceDisplay = normalizeDisplayFallback(extract.text(source));
    const choiceDisplay = choice ? normalizeDisplayFallback(extract.text(choice.math_content || choice.text)) : '';
    if (expected !== sourceDisplay && expected !== choiceDisplay) return false;
    return !choices.some(other => other !== choice
      && normalizeDisplayFallback(extract.text(other.math_content || other.text)) === expected);
  }

  function losslessChoiceText(content, fallbackText) {
    const meta = content || extract.metadata(fallbackText);
    if (canonicalize(meta).status !== 'ok') return null;
    const displayText = typeof fallbackText === 'string' && fallbackText.trim()
      ? fallbackText.trim()
      : extract.text(meta);
    if (displayText && softCompare(meta, displayText).status === 'equal') return displayText;
    const promptText = toPromptContent(meta);
    return promptText.ok ? promptText.text : displayText;
  }

  function errorCode(reason, status = 'different') {
    if (/MathJax|render/.test(reason || '')) return 'NOT_RENDERED';
    if (/mất cấu trúc/.test(reason || '')) return 'LOSSY_DATABASE';
    if (/nhiều|trùng/.test(reason || '')) return 'MULTIPLE_MATCHES';
    if (/mâu thuẫn/.test(reason || '')) return 'ID_CONFLICT';
    return status === 'unsupported' ? 'UNSUPPORTED_SYNTAX' : status === 'incomplete' ? 'INCOMPLETE_SOURCE' : 'CONTENT_DIFFERENT';
  }

  function resolveChoice(choices, saved, optionId, imageRefs) {
    if (imageRefs !== undefined && imageRefs !== null) {
      const refs = Array.isArray(imageRefs) ? imageRefs : [imageRefs];
      const normalize = value => {
        if (typeof value !== 'string') return null;
        const source = value.trim();
        if (/^data:image\/[\w.+-]+;base64,/i.test(source)) return source.replace(/\s/g, '');
        if (/^https?:\/\//i.test(source) || /^blob:(?:https?:\/\/|null\/)/i.test(source)) {
          try { return new URL(source).href; } catch (_) { return null; }
        }
        return null;
      };
      const wanted = refs.map(normalize);
      if (!wanted.length || wanted.some(ref => !ref)) {
        return { status: 'unsupported', reason: 'Định danh ảnh phải là URL http/https hoặc data:image/...;base64,...', choice: null };
      }
      const matches = choices.filter(choice => {
        const sources = (choice.images || []).map(image => normalize(typeof image === 'string' ? image : image.src));
        return sources.length === wanted.length && sources.every((source, index) => source && source === wanted[index]);
      });
      if (matches.length !== 1) {
        return { status: 'different', reason: matches.length ? 'Khớp nhiều lựa chọn có cùng ảnh' : 'Không có lựa chọn khớp nguồn ảnh', choice: null };
      }
      const choice = matches[0];
      const ids = optionId != null ? choices.filter(c => c.idOption != null && String(c.idOption) === String(optionId)) : [];
      if (optionId != null && choices.some(c => c.idOption != null) && (ids.length !== 1 || ids[0] !== choice)) {
        return { status: 'different', reason: 'ID đáp án và ảnh mâu thuẫn', choice: null };
      }
      const current = canonicalize(choice.math_content || choice.text || '');
      if (current.status !== 'ok') return { ...current, choice: null };
      const content = canonicalize(saved || '');
      if (content.status !== 'ok') return { ...content, choice: null };
      if (current.key && content.key && compare(saved, choice.math_content || choice.text).status !== 'equal') {
        return { status: 'different', reason: 'Nội dung đáp án và ảnh mâu thuẫn', choice: null };
      }
      return { status: 'equal', reason: '', choice };
    }

    const hasSaved = hasSourceContent(saved);
    if (hasSaved && (typeof saved === 'string' || saved.origin === 'inferred')) {
      const savedKey = canonicalize(saved).key;
      function flattened(node, includeRootDegree) {
        if (!node) return '';
        if (node.t === 'row') return node.items.map(n => flattened(n, includeRootDegree)).join('');
        if (node.t === 'fraction') return flattened(node.numerator, includeRootDegree) + flattened(node.denominator, includeRootDegree);
        if (node.t === 'script') return flattened(node.base, includeRootDegree) + flattened(node.sub, includeRootDegree) + flattened(node.sup, includeRootDegree);
        if (node.t === 'root') return flattened(node.body, includeRootDegree) + (includeRootDegree ? flattened(node.degree, includeRootDegree) : '');
        if (node.t === 'table') return node.rows.flat().map(n => flattened(n, includeRootDegree)).join('');
        if (node.body) return flattened(node.body, includeRootDegree);
        return render(node);
      }
      const ambiguous = savedKey && choices.some(choice => {
        const candidate = canonicalize(choice.math_content || choice.text);
        if (candidate.status !== 'ok' || candidate.key === savedKey
            || !/"t":"(?:fraction|script|root|table)"/.test(candidate.key)) return false;
        return [false, true].some(includeRootDegree => canonicalize({
          version: 1,
          segments: candidate.parts.map(part => (
            part.t === 'math'
              ? { format: 'plain', raw: flattened(part.body, includeRootDegree) }
              : { format: 'text', raw: part.v }
          ))
        }).key === savedKey);
      });
      if (ambiguous) {
        return { status: 'incomplete', reason: 'Database cũ có thể đã mất cấu trúc; hãy lấy lại từ đề/History', choice: null };
      }
    }

    const comparisons = hasSaved ? choices.map(choice => compare(saved, choice.math_content || choice.text)) : [];
    const matches = choices.filter((_c, i) => comparisons[i]?.status === 'equal');
    const ids = optionId !== undefined && optionId !== null ? choices.filter(c => c.idOption !== undefined && String(c.idOption) === String(optionId)) : [];
    const bad = comparisons.find(c => c.status === 'unsupported' || c.status === 'incomplete');
    if (bad && !(ids.length === 1 && matches.length === 1 && matches[0] === ids[0])) return { ...bad, choice: null };
    if (matches.length > 1 || ids.length > 1) return { status: 'different', reason: 'Khớp nhiều lựa chọn', choice: null };
    if (optionId != null && choices.some(c => c.idOption != null) && ids.length !== 1) {
      return { status: 'different', code: 'ID_CONFLICT', reason: 'ID đáp án không tồn tại trong các lựa chọn hiện tại', choice: null };
    }
    if (ids.length && hasSaved && matches[0] !== ids[0]) return { status: 'different', reason: 'ID đáp án và nội dung mâu thuẫn', choice: null };
    const choice = matches[0] || (!hasSaved && ids[0]);
    return choice ? { status: 'equal', reason: '', choice } : { status: 'different', reason: 'Không có lựa chọn khớp duy nhất', choice: null };
  }

  function verifyChoice(choices, saved, optionId, imageRefs, context = {}) {
    const failVerification = (code, reason, status = 'different') => ({
      status,
      code,
      reason,
      choice: null,
      verification: { version: 1, basis: 'blocked', reason }
    });

    const ids = optionId == null ? [] : choices.filter(choice => choice.idOption != null && String(choice.idOption) === String(optionId));
    if (optionId != null && ids.length !== 1) return failVerification('ID_CONFLICT', 'ID lựa chọn không khớp duy nhất.');

    const labels = context.snapshotValid && context.label != null
      ? choices.filter(choice => String(choice.label).toUpperCase() === String(context.label).toUpperCase())
      : [];
    if (labels.length > 1) return failVerification('MULTIPLE_MATCHES', 'Nhãn lựa chọn bị trùng.');
    if (ids.length && labels.length && ids[0] !== labels[0]) return failVerification('ID_CONFLICT', 'ID lựa chọn và chữ cái mâu thuẫn.');

    const byIdentity = ids[0] || labels[0] || null;
    const hasSource = hasSourceContent(saved);

    if (hasSource || imageRefs != null) {
      const resolved = resolveChoice(choices, saved, optionId, imageRefs);
      if (resolved.status === 'equal') {
        if (labels.length && labels[0] !== resolved.choice) {
          const diagnostic = compare(saved, labels[0].math_content || labels[0].text).diagnostic;
          return {
            ...failVerification('ID_CONFLICT', 'Nội dung và chữ cái của snapshot mâu thuẫn.'),
            ...(diagnostic ? { diagnostic: { ...diagnostic, choiceLabel: labels[0].label } } : {})
          };
        }
        return {
          ...resolved,
          verification: {
            version: 1,
            basis: 'structured',
            reason: imageRefs != null ? 'Nguồn ảnh khớp duy nhất' : 'Nội dung có cấu trúc khớp duy nhất'
          }
        };
      }
      if (imageRefs != null) return resolved;
      if (/mất cấu trúc/.test(resolved.reason || '')) return resolved;

      const target = byIdentity || null;
      if (target) {
        const targetSource = target.math_content || target.text;
        const compared = softCompare(saved, targetSource);
        if (compared.status === 'equal') {
          return {
            status: 'equal',
            code: compared.code === 'SOFT_MATCH' ? 'SOFT_MATCH' : 'IDENTITY_MATCH',
            reason: '',
            choice: target,
            verification: {
              version: 1,
              basis: ids.length ? 'structured' : 'snapshot',
              evidence: ids.length ? 'option_id' : 'snapshot_label',
              reason: 'Định danh lựa chọn và nội dung có cấu trúc khớp'
            }
          };
        }

        // Check if supplied text clearly matches a DIFFERENT choice (real AI letter typo)
        const otherMatch = choices.find(choice => choice !== target && (
          softCompare(saved, choice.math_content || choice.text).status === 'equal'
          || exactSourceMatch(saved, choice.math_content || choice.text)
        ));
        if (otherMatch) {
          const diag = compare(saved, targetSource).diagnostic;
          return {
            ...failVerification('ID_CONFLICT', 'ID/chữ cái và nội dung đáp án mâu thuẫn.'),
            ...(diag ? { diagnostic: { ...diag, choiceLabel: target.label } } : {})
          };
        }

        // Exact raw source match (for unsupported syntax)
        const rawMatches = choices.filter(choice => exactSourceMatch(saved, choice.math_content || choice.text));
        if (rawMatches.includes(target)) {
          return {
            status: 'equal',
            code: 'SOURCE_MATCH',
            reason: '',
            choice: target,
            verification: {
              version: 1,
              basis: 'snapshot',
              evidence: 'exact_source',
              reason: 'Định danh lựa chọn và nguồn nguyên dạng khớp'
            }
          };
        }

        // Soft Cross-Check in Best-Effort mode: if parser couldn't parse AI's LaTeX/Physics text
        // (unsupported/incomplete) and it doesn't match any other option, trust snapshot/ID!
        if (context.allowSnapshotOverrideOnUnsupported && (compared.status === 'unsupported' || compared.status === 'incomplete')) {
          return {
            status: 'equal',
            code: 'SNAPSHOT_OVERRIDE',
            reason: '',
            warning: `Không phân tích hết cú pháp văn bản đáp án (${compared.reason}); đã ưu tiên theo định danh/snapshot.`,
            choice: target,
            verification: {
              version: 1,
              basis: context.snapshotValid ? 'snapshot' : 'structured',
              evidence: ids.length ? 'option_id' : 'snapshot_label',
              reason: 'Ưu tiên định danh/snapshot khi văn bản chép lại có cú pháp chưa phân tích hết'
            }
          };
        }

        if (compared.status === 'different') {
          return {
            ...failVerification('ID_CONFLICT', 'ID/chữ cái và nội dung đáp án mâu thuẫn.'),
            diagnostic: { ...compared.diagnostic, choiceLabel: target.label }
          };
        }
      }

      // No primary identity (Tier 3: shuffled or legacy DB)
      const softMatches = choices.filter(choice => softCompare(saved, choice.math_content || choice.text).status === 'equal');
      if (softMatches.length === 1 && (!target || target === softMatches[0])) {
        return {
          status: 'equal',
          code: 'SOFT_MATCH',
          reason: '',
          choice: softMatches[0],
          verification: { version: 1, basis: 'structured', reason: 'Nội dung chuẩn hóa mềm khớp duy nhất' }
        };
      }

      const rawMatches = choices.filter(choice => exactSourceMatch(saved, choice.math_content || choice.text));
      if (rawMatches.length === 1 && !target) {
        return {
          status: 'equal',
          code: 'SOURCE_MATCH',
          reason: '',
          choice: rawMatches[0],
          verification: {
            version: 1,
            basis: 'snapshot',
            evidence: 'exact_source',
            reason: 'Nguồn công thức nguyên dạng khớp duy nhất'
          }
        };
      }
      if (rawMatches.length > 1) return failVerification('MULTIPLE_MATCHES', 'Nguồn nguyên dạng khớp nhiều lựa chọn.');

      // Token similarity is diagnostic-only by default: never guess a choice
      // from fuzzy resemblance. Callers may opt in explicitly.
      if (!target && context.allowSimilarityFallback === true
          && (resolved.status === 'unsupported' || resolved.status === 'incomplete')
          && choices.length >= 2) {
        const scored = choices
          .map(choice => ({ choice, score: similarityScore(saved, choice.math_content || choice.text) }))
          .sort((a, b) => b.score - a.score);
        const best = scored[0];
        const second = scored[1];
        if (best && best.score >= 0.85 && (!second || best.score - second.score >= 0.20)) {
          return {
            status: 'equal',
            code: 'FUZZY_MATCH',
            reason: '',
            warning: `Khớp gần đúng (${Math.round(best.score * 100)}%) cho phương án ${best.choice.label}.`,
            choice: best.choice,
            verification: { version: 1, basis: 'structured', evidence: 'token_similarity', reason: 'Khớp tương đồng token an toàn' }
          };
        }
      }

      return {
        ...resolved,
        code: resolved.code || (target ? 'ID_CONFLICT' : errorCode(resolved.reason, resolved.status)),
        ...(target ? { diagnostic: { ...sourceDifference(saved, target.math_content || target.text), choiceLabel: target.label } } : {}),
        choice: null
      };
    }

    if (!byIdentity) return failVerification('SNAPSHOT_EXPIRED', 'Thiếu nội dung/ID và snapshot hợp lệ.');
    const targetSource = byIdentity.math_content || byIdentity.text;
    if (!toPromptContent(targetSource).ok && !(byIdentity.images || []).length) {
      return failVerification('SCRAPE_INCOMPLETE', 'Lựa chọn được chỉ định chưa có nguồn.', 'incomplete');
    }
    if (!context.snapshotValid && canonicalize(targetSource).status !== 'ok') {
      return failVerification('SNAPSHOT_EXPIRED', 'Công thức chưa hỗ trợ cần snapshot hiện tại để dùng ID.');
    }
    return {
      status: 'equal',
      code: 'IDENTITY_MATCH',
      reason: '',
      choice: byIdentity,
      verification: {
        version: 1,
        basis: context.snapshotValid ? 'snapshot' : 'structured',
        evidence: ids.length ? 'option_id' : 'snapshot_label',
        reason: ids.length ? 'ID lựa chọn hợp lệ' : 'Chữ cái của snapshot hiện tại'
      }
    };
  }

  function validateExam(questions, entries, options = {}) {
    const mode = options.mode === 'bestEffort' ? 'bestEffort' : 'strict';
    const allowSnapshotOverrideOnUnsupported = options.allowSnapshotOverrideOnUnsupported ?? (mode === 'bestEffort');
    const issues = [], warnings = [], mappings = [], skipped = [], used = new Set();
    const LOCAL_RENDER_CODES = new Set(['SCRAPE_INCOMPLETE', 'NOT_RENDERED']);
    const blankNumbers = new Set();
    const snapshotQuestions = options.snapshotQuestions || questions;
    let snapshotMatch = false;
    if (options.snapshotId && options.snapshotSignature === signature(snapshotQuestions)) {
      if (snapshotQuestions === questions) {
        snapshotMatch = true;
      } else {
        const snapshotSigs = new Set(snapshotQuestions.map(full => signature([full])));
        snapshotMatch = questions.every(q => snapshotSigs.has(signature([q])));
      }
    }
    const snapshotValid = snapshotMatch;

    const add = (q, result, source, label) => {
      const value = readContent(source || '');
      const issue = {
        number: q?.number ?? null,
        id: q?.sourceId || null,
        label: label ?? null,
        status: result.status || 'different',
        code: result.code || errorCode(result.reason, result.status),
        phase: result.phase || 'match',
        origin: source?.origin && source.origin !== 'source' ? source.origin : q?.origin || source?.origin || null,
        reason: result.reason,
        ...(result.diagnostic ? { diagnostic: result.diagnostic } : {}),
        source: value.segments.map(s => ({ format: s.format, raw: String(s.raw).slice(0, 8192) }))
      };
      issues.push(issue);
      return issue;
    };

    const recordSkipped = (q, issue) => {
      if (!q?.number) return;
      if (!skipped.some(item => item.number === q.number)) {
        skipped.push({ number: q.number, id: q.sourceId || null, code: issue.code, reason: issue.reason });
      }
    };

    entries = entries.filter(entry => {
      if (entry && typeof entry === 'object' && !Array.isArray(entry)) return true;
      add(null, { status: 'unsupported', code: 'INVALID_DATABASE_ENTRY', reason: 'Mỗi đáp án phải là một object JSON.' });
      return false;
    });

    if (!questions.length || (options.expectedTotal && questions.length !== options.expectedTotal)) {
      add(null, { status: 'incomplete', code: 'INCOMPLETE_EXAM', reason: 'Chưa đọc đủ toàn bộ đề.' });
    }

    const ids = new Set(), numbers = new Set();
    for (const q of questions) {
      const start = issues.length;
      if (q.readError) {
        const issue = add(q, { status: 'incomplete', code: 'SCRAPE_INCOMPLETE', phase: 'scrape', reason: q.readError });
        recordSkipped(q, issue);
      }
      if (numbers.has(q.number) || (q.sourceId && ids.has(String(q.sourceId)))) {
        const issue = add(q, { code: 'DUPLICATE_QUESTION', reason: 'ID hoặc số câu bị trùng trong đề.' });
        recordSkipped(q, issue);
      }
      numbers.add(q.number);
      if (q.sourceId) ids.add(String(q.sourceId));

      const choices = q.choices || [];
      if (q.readError || !['SHORT', 'ESSAY'].includes(q.answerType) && choices.length < Math.max(2, q.expectedChoiceCount || 0)) {
        const issue = add(q, { status: 'incomplete', code: 'NOT_RENDERED', reason: 'Chưa đọc đủ lựa chọn.' });
        recordSkipped(q, issue);
      }

      for (const [source, label] of [[q.math_content?.question || q.prompt, null], ...choices.map(c => [c.math_content || c.text, c.label])]) {
        const rendered = toPromptContent(source);
        if (!rendered.ok && !(label && choices.find(c => c.label === label)?.images?.length)) {
          const problem = rendered.diagnostics[0] || {};
          const issue = add(q, {
            status: rendered.status,
            code: problem.reason?.includes('MathJax') ? 'NOT_RENDERED' : 'SCRAPE_INCOMPLETE',
            phase: 'scrape',
            reason: problem.reason || 'Nguồn câu hỏi hoặc lựa chọn chưa đầy đủ'
          }, source, label);
          recordSkipped(q, issue);
        } else {
          for (const diagnostic of rendered.diagnostics) {
            warnings.push({
              number: q.number,
              id: q.sourceId || null,
              label,
              origin: source?.origin && source.origin !== 'source' ? source.origin : q.origin || source?.origin || null,
              phase: 'parse',
              format: diagnostic.format,
              status: diagnostic.status,
              reason: diagnostic.reason
            });
          }
        }
      }

      const candidates = entries.filter(e => {
        const id = e.id ?? e.question_id ?? e.sourceId;
        if (id != null && String(id).trim()) return String(id) === String(q.sourceId);
        const prompt = (hasSourceContent(e.math_content?.question) ? e.math_content.question : null)
          || e.noi_dung_cau_hoi || e.question_text || e.q_content;
        if (hasSourceContent(prompt)) {
          return softCompare(prompt, q.math_content?.question || q.prompt).status === 'equal'
            || exactSourceMatch(prompt, q.math_content?.question || q.prompt);
        }
        const effectiveSnapshotId = e.snapshot_id ?? (options.allowImplicitSnapshot && snapshotValid ? options.snapshotId : undefined);
        return snapshotValid && effectiveSnapshotId === options.snapshotId && Number(e.cau ?? e.q ?? e.number) === q.number;
      });

      if (candidates.length !== 1) {
        const issue = add(q, {
          code: candidates.length ? 'MULTIPLE_MATCHES' : 'MISSING_ANSWER',
          reason: candidates.length
            ? 'Nhiều đáp án khớp cùng câu.'
            : 'Thiếu đáp án khớp ID/nội dung câu; dữ liệu chỉ có số thứ tự cần snapshot_id hợp lệ.'
        });
        recordSkipped(q, issue);
        continue;
      }

      const rawEntry = candidates[0];
      used.add(rawEntry);
      const hasExplicitAnswerEvidence = Boolean(
        hasSourceContent(rawEntry.math_content?.answer) || rawEntry.noi_dung_dap_an_goc || rawEntry.noi_dung_dap_an
        || rawEntry.answer_text || rawEntry.a_content || rawEntry.id_dap_an || rawEntry.answer_id || rawEntry.answerId
        || rawEntry.anh_dap_an || rawEntry.answer_images
        || (rawEntry.math_content?.statements && Object.values(rawEntry.math_content.statements).some(hasSourceContent))
        || rawEntry.noi_dung_cac_y || rawEntry.statement_texts || rawEntry.choiceTexts || rawEntry.id_cac_y
      );
      const implicitApplied = rawEntry.snapshot_id == null && options.allowImplicitSnapshot && snapshotValid && !hasExplicitAnswerEvidence;
      const entry = implicitApplied ? { ...rawEntry, snapshot_id: options.snapshotId } : rawEntry;

      const declared = String(entry.loai ?? entry.type ?? q.answerType).toUpperCase();
      const types = {
        MCQ: 'MCQ', SINGLE: 'MCQ', SINGLE_CHOICE: 'MCQ', 0: 'MCQ',
        TF: 'TF', TRUE_FALSE: 'TF', 1: 'TF',
        SHORT: 'SHORT', SA: 'SHORT', SHORT_ANSWER: 'SHORT', FILL_IN: 'SHORT', 2: 'SHORT',
        ESSAY: 'ESSAY', FREE_TEXT: 'ESSAY', FREETEXT: 'ESSAY', 'FREE-TEXT': 'ESSAY',
        TEXT: 'ESSAY', TL: 'ESSAY', TU_LUAN: 'ESSAY', WRITING: 'ESSAY', OPEN: 'ESSAY'
      };
      if (types[declared] !== q.answerType) {
        warnings.push({
          number: q.number,
          id: q.sourceId || null,
          label: null,
          origin: entry.origin || null,
          phase: 'match',
          status: 'different',
          reason: `Database ghi ${types[declared] || declared || 'không rõ'}, câu hiện tại là ${q.answerType}; xác minh theo câu hiện tại.`
        });
      }

      const positional = snapshotValid && entry.snapshot_id === options.snapshotId;
      const savedPrompt = (hasSourceContent(entry.math_content?.question) ? entry.math_content.question : null)
        || entry.noi_dung_cau_hoi || entry.question_text;
      if (hasSourceContent(savedPrompt)) {
        const livePrompt = q.math_content?.question || q.prompt;
        let result = softCompare(savedPrompt, livePrompt);
        let promptMatched = result.status === 'equal' || exactSourceMatch(savedPrompt, livePrompt);
        if (!promptMatched) {
          let strippedLive = null;
          if (livePrompt && typeof livePrompt === 'object' && Array.isArray(livePrompt.segments)) {
            const segs = livePrompt.segments;
            if (segs[0]?.format === 'text' && /^\s*\[Đoạn tư liệu:/i.test(String(segs[0].raw || ''))) {
              const closeIdx = segs.findIndex((seg, idx) => idx > 0 && seg?.format === 'text' && /^\s*\]\s*$/.test(String(seg.raw || '')));
              if (closeIdx > 0 && closeIdx + 1 < segs.length) {
                strippedLive = { version: 1, segments: segs.slice(closeIdx + 1) };
              }
            }
          } else if (typeof livePrompt === 'string' && /^\s*\[Đoạn tư liệu:/i.test(livePrompt)) {
            const after = livePrompt.replace(/^\s*\[Đoạn tư liệu:[\s\S]*?\]\s*/i, '');
            if (after && after !== livePrompt) strippedLive = after;
          }
          if (strippedLive && hasSourceContent(strippedLive)) {
            const subResult = softCompare(savedPrompt, strippedLive);
            if (subResult.status === 'equal' || exactSourceMatch(savedPrompt, strippedLive)) {
              result = subResult;
              promptMatched = true;
            }
          }
        }
        if (!promptMatched) {
          if (allowSnapshotOverrideOnUnsupported && (result.status === 'unsupported' || result.status === 'incomplete')) {
            warnings.push({
              number: q.number,
              id: q.sourceId || null,
              label: null,
              phase: 'match',
              status: result.status,
              reason: `Không phân tích hết nội dung câu hỏi chép lại (${result.reason}); đã đối chiếu theo ID câu.`
            });
          } else {
            const issue = add(q, { ...result, code: 'QUESTION_ID_CONFLICT', reason: 'ID câu và nội dung đề mâu thuẫn.' }, savedPrompt);
            recordSkipped(q, issue);
          }
        }
      }

      const isBlankEntry = entry.bo_trong === true || entry.blank === true;
      if (isBlankEntry) {
        const supplied = entry.dap_an ?? entry.answer ?? entry.a;
        if (supplied != null && String(supplied).trim() !== '') {
          const issue = add(q, { code: 'BLANK_WITH_ANSWER', reason: 'Mục bỏ trống không được kèm dap_an.' });
          recordSkipped(q, issue);
        } else if (!options.allowBlank) {
          const issue = add(q, { code: 'BLANK_NOT_ALLOWED', reason: 'Chỉ lượt CLI có kế hoạch điểm mục tiêu đã xác minh mới được bỏ trống câu.' });
          recordSkipped(q, issue);
        } else if (issues.slice(start).every(issue => issue.phase === 'scrape' && LOCAL_RENDER_CODES.has(issue.code))) {
          // Local render failure only: identity already matched above, so the
          // blank is recorded (diagnostics move to warnings/skipped) instead
          // of poisoning the whole exam. Identity/global issues still block.
          for (const renderIssue of issues.slice(start)) {
            warnings.push({
              number: q.number,
              id: q.sourceId || null,
              label: renderIssue.label ?? null,
              phase: 'scrape',
              status: renderIssue.status,
              code: renderIssue.code,
              reason: renderIssue.reason
            });
          }
          mappings.push({
            question: q,
            entry,
            answer: null,
            blank: true,
            verification: {
              version: 1,
              basis: 'blank',
              reason: entry.blank_reason
                ? String(entry.blank_reason)
                : 'ID/nội dung câu khớp và câu được đánh dấu bỏ trống theo kế hoạch đã xác minh',
              ...(entry.blank_reason || entry.forced_blank || entry.blank_forced ? { forcedBlank: true } : {})
            }
          });
          blankNumbers.add(q.number);
        }
        continue;
      }

      const answer = entry.dap_an ?? entry.answer ?? entry.a;
      if (q.answerType === 'SHORT' || q.answerType === 'ESSAY') {
        let textAnswer = '';
        if (q.answerType === 'ESSAY' && Array.isArray(answer)) {
          textAnswer = answer.map(item => item == null ? '' : String(item).trim()).filter(Boolean).join('\n');
        } else if (q.answerType === 'ESSAY' && answer && typeof answer === 'object') {
          textAnswer = Object.entries(answer)
            .map(([k, v]) => v == null || String(v).trim() === '' ? '' : `${k}) ${String(v).trim()}`)
            .filter(Boolean)
            .join('\n');
        } else if (answer != null) {
          textAnswer = String(answer).trim();
        }
        if (!textAnswer) {
          const issue = add(q, {
            code: 'MISSING_ANSWER',
            reason: q.answerType === 'ESSAY' ? 'Thiếu đáp án tự luận/nhập văn bản.' : 'Thiếu đáp án trả lời ngắn.'
          });
          recordSkipped(q, issue);
        }
        if (issues.length === start) {
          mappings.push({
            question: q,
            entry,
            answer: textAnswer,
            verification: {
              version: 1,
              basis: 'structured',
              reason: q.answerType === 'ESSAY'
                ? 'ID/nội dung câu khớp và nội dung bài làm tự luận hợp lệ'
                : 'ID/nội dung câu khớp và giá trị trả lời ngắn hợp lệ'
            }
          });
        }
        continue;
      }

      if (q.answerType === 'TF') {
        const texts = entry.noi_dung_cac_y || entry.statement_texts || entry.choiceTexts || {};
        const sources = entry.math_content?.statements || {};
        const choiceIds = entry.id_cac_y || {};
        const keys = [...new Set([...Object.keys(texts), ...Object.keys(sources), ...Object.keys(choiceIds)])];
        const mapped = {}, evidence = [];
        for (const key of keys.length ? keys : Object.keys(answer || {})) {
          const source = (hasSourceContent(sources[key]) ? sources[key] : null) || texts[key];
          const result = verifyChoice(choices, source, choiceIds[key], null, {
            snapshotValid: positional,
            label: positional ? key : null,
            allowSnapshotOverrideOnUnsupported,
            allowSimilarityFallback: options.allowSimilarityFallback
          });
          if (result.status !== 'equal') {
            const issue = add(q, result, source, key);
            recordSkipped(q, issue);
            continue;
          }
          if (result.warning) {
            warnings.push({ number: q.number, id: q.sourceId || null, label: key, phase: 'match', status: 'warning', reason: result.warning });
          }
          if (hasSourceContent(sources[key]) && hasSourceContent(texts[key])) {
            const additional = verifyChoice(choices, texts[key], choiceIds[key], null, {
              snapshotValid: positional,
              label: positional ? key : null,
              allowSnapshotOverrideOnUnsupported
            });
            const consistentDisplay = additional.status !== 'equal' && !additional.choice
              && matchesDisplayFallback(choices, sources[key], texts[key], result.choice);
            if (!consistentDisplay && (additional.status !== 'equal' || additional.choice !== result.choice)) {
              const issue = add(q, { code: 'ID_CONFLICT', reason: 'Nguồn và nội dung ý Đúng/Sai mâu thuẫn hoặc chưa xác minh được.' }, texts[key], key);
              recordSkipped(q, issue);
              continue;
            }
          }
          const label = result.choice.label, value = answer?.[key];
          if (Object.hasOwn(mapped, label)) {
            const issue = add(q, { code: 'MULTIPLE_MATCHES', reason: 'Nhiều ý cùng khớp một lựa chọn Đúng/Sai.' }, source, key);
            recordSkipped(q, issue);
          } else if (!/^(?:đúng|dung|sai|true|false|1|0)$/i.test(String(value))) {
            const issue = add(q, { code: 'MISSING_ANSWER', reason: 'Thiếu giá trị Đúng/Sai hợp lệ.' }, '', key);
            recordSkipped(q, issue);
          } else {
            mapped[label] = /^(?:đúng|dung|true|1)$/i.test(String(value)) ? 'Đúng' : 'Sai';
            evidence.push(result.verification);
          }
        }
        if (Object.keys(mapped).length !== choices.length) {
          const issue = add(q, { code: 'MISSING_ANSWER', reason: 'Chưa xác minh đủ các ý Đúng/Sai.' });
          recordSkipped(q, issue);
        }
        if (!keys.length && !positional) {
          const issue = add(q, { code: 'SNAPSHOT_EXPIRED', reason: 'Đáp án Đúng/Sai theo vị trí cần snapshot_id của đề hiện tại.' });
          recordSkipped(q, issue);
        }
        if (issues.length === start) {
          mappings.push({
            question: q,
            entry,
            answer: mapped,
            verification: {
              version: 1,
              basis: evidence.some(e => e.basis === 'snapshot') ? 'snapshot' : 'structured',
              statements: evidence,
              reason: 'Các ý Đúng/Sai khớp duy nhất'
            }
          });
        }
        continue;
      }

      const source = (hasSourceContent(entry.math_content?.answer) ? entry.math_content.answer : null)
        || entry.noi_dung_dap_an_goc || entry.noi_dung_dap_an || entry.answer_text || entry.a_content;
      const imageRefs = entry.anh_dap_an ?? entry.answer_images;
      const optionId = entry.id_dap_an ?? entry.answer_id ?? entry.answerId;
      const resolution = verifyChoice(choices, source, optionId, imageRefs, {
        snapshotValid: positional,
        label: positional ? answer : null,
        allowSnapshotOverrideOnUnsupported,
        allowSimilarityFallback: options.allowSimilarityFallback
      });
      if (resolution.warning) {
        warnings.push({ number: q.number, id: q.sourceId || null, label: null, phase: 'match', status: 'warning', reason: resolution.warning });
      }
      const suppliedText = entry.noi_dung_dap_an_goc || entry.noi_dung_dap_an || entry.answer_text || entry.a_content;
      if (hasSourceContent(entry.math_content?.answer) && hasSourceContent(suppliedText) && resolution.status === 'equal') {
        const supplied = verifyChoice(choices, suppliedText, optionId, imageRefs, {
          snapshotValid: positional,
          label: positional ? answer : null,
          allowSnapshotOverrideOnUnsupported
        });
        const consistentDisplay = supplied.status !== 'equal' && !supplied.choice
          && matchesDisplayFallback(choices, entry.math_content.answer, suppliedText, resolution.choice);
        if (!consistentDisplay && (supplied.status !== 'equal' || supplied.choice !== resolution.choice)) {
          const issue = add(q, { ...supplied, code: 'ID_CONFLICT', reason: 'Nguồn và nội dung đáp án người dùng gửi mâu thuẫn hoặc chưa xác minh được.' }, suppliedText);
          recordSkipped(q, issue);
        }
      }
      if (resolution.status !== 'equal') {
        const comparisons = source ? choices.map(c => ({ ...compare(source, c.math_content || c.text), label: c.label })) : [];
        const difference = comparisons.find(c => c.diagnostic);
        const issue = add(q, {
          ...resolution,
          ...(!resolution.diagnostic && difference ? { diagnostic: { ...difference.diagnostic, choiceLabel: difference.label } } : {})
        }, source);
        recordSkipped(q, issue);
      } else if (issues.length === start) {
        mappings.push({
          question: q,
          entry,
          choice: resolution.choice,
          answer: resolution.choice.label,
          verification: resolution.verification
        });
      }
    }

    for (const entry of entries) {
      if (!used.has(entry)) {
        add(null, {
          code: 'QUESTION_NOT_FOUND',
          reason: `Không tìm thấy câu của đáp án ID ${entry.id ?? entry.sourceId ?? 'không có'}, số ${entry.cau ?? entry.q ?? '?'}.`
        }, entry.math_content?.question || entry.noi_dung_cau_hoi);
      }
    }

    const effectiveIssues = issues.filter(issue => !(blankNumbers.has(issue.number) && LOCAL_RENDER_CODES.has(issue.code)));
    return {
      version: 2,
      ok: !effectiveIssues.length,
      canRunPartial: mappings.length > 0,
      count: questions.length,
      readyCount: mappings.length,
      skippedCount: skipped.length,
      issues: effectiveIssues,
      skipped,
      warnings,
      mappings
    };
  }

  function matchReport(validation, versions = {}) {
    return {
      version: 1,
      canonicalVersion: 2,
      ...versions,
      ok: validation.ok,
      count: validation.count,
      readyCount: validation.readyCount ?? validation.mappings?.length ?? 0,
      skippedCount: validation.skippedCount ?? validation.skipped?.length ?? 0,
      skipped: validation.skipped || [],
      issues: validation.issues,
      warnings: validation.warnings || [],
      verified: (validation.mappings || []).map(mapping => ({
        number: mapping.question.number,
        id: mapping.question.sourceId || null,
        basis: mapping.verification?.basis || 'structured',
        reason: mapping.verification?.reason || ''
      }))
    };
  }

  return {
    canonicalize,
    compare,
    softCompare,
    similarityScore,
    toPromptContent,
    sourceFingerprint,
    signature,
    hasSourceContent,
    losslessChoiceText,
    errorCode,
    resolveChoice,
    verifyChoice,
    validateExam,
    matchReport
  };
});
