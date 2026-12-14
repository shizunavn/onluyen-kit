(function (root, factory) {
  const mod = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = mod;
  else {
    root.OnluyenKit = root.OnluyenKit || {};
    root.OnluyenKit.promptBuilder = mod;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  'use strict';

  const domUtils = typeof require === 'function'
    ? require('./dom-utils')
    : root.OnluyenKit?.domUtils;
  const extract = typeof require === 'function'
    ? require('./content-extract')
    : root.OnluyenKit?.contentExtract;
  const matcher = typeof require === 'function'
    ? require('./matcher')
    : root.OnluyenKit?.matcher;

  function promptImageFiles(questions) {
    const files = [];
    for (const question of questions || []) {
      domUtils.uniqueImages(question.images).forEach((image, index) => {
        files.push({
          question: question.number,
          index: index + 1,
          filename: `Onluyen-Prompt/cau-${String(question.number).padStart(2, '0')}-anh-${String(index + 1).padStart(2, '0')}.${domUtils.imageExtension(image)}`,
          src: image.src,
          alt: image.alt || '',
          choiceLabels: (question.choices || [])
            .filter(choice => (choice.images || []).some(item => item.src === image.src))
            .map(choice => choice.label)
        });
      });
    }
    return files;
  }

  function promptSource(source, number, label) {
    const result = matcher.toPromptContent(source);
    if (!result.ok) {
      throw new Error(`Câu ${number}${label ? `, lựa chọn ${label}` : ''}: ${result.diagnostics[0]?.reason || 'thiếu nguồn nội dung'}.`);
    }
    return result.text;
  }

  function buildAIPrompt(questions, snapshotId, options = {}) {
    const inspection = extract.inspectPromptSources(questions);
    const report = matcher.matchReport(inspection, options.versions || {});
    if (!report.ok) {
      const message = report.issues.map(issue => {
        const source = issue.source?.length ? ` Nguồn: ${extract.text({ version: 1, segments: issue.source }).slice(0, 240)}.` : '';
        return `${issue.number ? `Câu ${issue.number}${issue.label ? `, ý ${issue.label}` : ''}` : 'Đề'}${issue.id ? ` #${issue.id}` : ''}: ${issue.reason}${source}`;
      }).join('\n');
      throw Object.assign(new Error(message || 'Kiểm tra đề thất bại.'), { report });
    }

    const lines = [
      'Bạn là chuyên gia giải đề thi. Hãy giải chính xác 100% các câu hỏi dưới đây.',
      '',
      'QUY TẮC ĐỊNH DẠNG ĐÁP ÁN (BẮT BUỘC TUÂN THỦ):',
      '1. Trả về DUY NHẤT JSON hợp lệ trong khối mã ```json ... ``` (không thêm giải thích ngoài JSON).',
      `snapshot_id: ${snapshotId}`,
      '2. Ưu tiên định dạng object bọc gọn (không cần chép lại nội dung phương án nếu đã có snapshot_id):',
      `   {"snapshot_id": "${snapshotId}", "answers": [`,
      '     {"cau": 1, "id": "123456", "loai": "MCQ", "dap_an": "A"},',
      '     {"cau": 2, "id": "123457", "loai": "TF", "dap_an": {"a": "Đúng", "b": "Sai", "c": "Đúng", "d": "Sai"}},',
      '     {"cau": 3, "id": "123458", "loai": "SHORT", "dap_an": "2"},',
      '     {"cau": 4, "id": "123459", "loai": "ESSAY", "dap_an": "Nội dung bài làm tự luận..."}',
      '   ]}',
      '   (Hoặc trả mảng JSON [...] trực tiếp, giữ đúng trường "cau", "id" nếu có, "loai" và "dap_an".)',
      '3. Nếu phương án có ghi "id_dap_an" hoặc "anh_dap_an" (lựa chọn bằng hình ảnh), hãy giữ kèm "id_dap_an" hoặc chỉ trả chữ cái "dap_an" theo đúng đề này; không cần chép chuỗi base64 dài.',
      '4. Với câu Trả lời ngắn (SHORT), giữ nguyên dấu phẩy, dấu trừ hoặc ký hiệu cần nhập.',
      '5. Với câu Tự luận / Nhập văn bản (ESSAY), trả về nội dung bài làm đầy đủ dạng chuỗi trong "dap_an" (nếu đề có các ý a, b, c, d bên trong thì ghi rõ từng ý và giải thích ngắn gọn nếu cần).',
      '',
      'DANH SÁCH CÂU HỎI:',
      ''
    ];

    const includeFilenames = options.includeFilenames !== false;
    for (const q of questions) {
      lines.push(`=== CÂU ${q.number} ===`);
      if (q.sourceId) lines.push(`ID câu: ${q.sourceId}`);
      lines.push(`Đề bài: ${promptSource(q.math_content?.question || q.prompt, q.number)}`);
      if (q.answerType === 'TF' || q.typeAnswer === 'TF') {
        lines.push('Loại câu hỏi: Đúng/Sai cho từng ý.');
      } else if (q.answerType === 'SHORT' || q.typeAnswer === 'SHORT') {
        lines.push('Loại câu hỏi: Trả lời ngắn. Trả về chính xác nội dung cần nhập vào ô đáp án.');
      } else if (q.answerType === 'ESSAY' || q.typeAnswer === 'ESSAY') {
        lines.push('Loại câu hỏi: Tự luận / Nhập văn bản tự do (ESSAY). Trả về đầy đủ nội dung bài làm vào "dap_an".');
      }
      if (q.choices && q.choices.length > 0) {
        lines.push('Các phương án:');
        for (const ch of q.choices) {
          const content = matcher.toPromptContent(ch.math_content || ch.text);
          lines.push(`${ch.label}${q.answerType === 'TF' || q.typeAnswer === 'TF' ? ')' : '.'} ${content.ok ? content.text : '[Lựa chọn bằng hình ảnh]'}`);
          if (ch.idOption != null) lines.push(`  id_dap_an: ${JSON.stringify(ch.idOption)}`);
          if (ch.images?.length) {
            if (ch.images.every(image => /^https?:\/\//i.test(image.src))) {
              lines.push(`  anh_dap_an: ${JSON.stringify(ch.images.map(image => image.src))}`);
            } else {
              lines.push('  Ảnh base64/blob được đính kèm trong file ảnh của phương án này; trả ID hoặc chữ cái theo snapshot, không mô tả bằng lời.');
            }
          }
        }
      }
      const questionImages = promptImageFiles([q]);
      if (questionImages.length) {
        lines.push(includeFilenames ? 'Hình ảnh của câu này được đính kèm hoặc lưu thành:' : 'Hình ảnh của câu này được đính kèm:');
        for (const image of questionImages) {
          lines.push(`- ${image.filename}${image.choiceLabels.length ? ` — phương án ${image.choiceLabels.join(', ')}` : ' — đề bài'}${image.alt ? ` (${image.alt})` : ''}`);
        }
        lines.push('Phải quan sát hình ảnh này trước khi chọn đáp án.');
      }
      lines.push('');
    }

    return { prompt: lines.join('\n'), report, images: promptImageFiles(questions) };
  }

  function splitPrompt(prompt, limit = 60000) {
    const blocks = String(prompt).split(/(?=^=== CÂU \d+ ===)/m);
    const header = blocks.shift();
    if (!blocks.length) {
      if (header.length > limit) throw new Error('Prompt vượt giới hạn và không có ranh giới câu để chia.');
      return [header];
    }
    const parts = [];
    let current = header;
    for (const block of blocks) {
      if (header.length + block.length > limit) {
        throw new Error('Một câu vượt giới hạn prompt; cần tăng giới hạn để xuất đầy đủ nguồn.');
      }
      if (current.length + block.length > limit) {
        parts.push(current);
        current = header;
      }
      current += block;
    }
    if (current !== header) parts.push(current);
    return parts;
  }

  function extractEntriesFromParsed(parsed) {
    if (Array.isArray(parsed)) return parsed;
    if (parsed && typeof parsed === 'object') {
      const list = parsed.answers || parsed.data || parsed.items || parsed.questions;
      if (Array.isArray(list)) {
        const topSnapshot = parsed.snapshot_id ?? parsed.snapshotId ?? null;
        return list.map(item => (
          item && typeof item === 'object' && !Array.isArray(item) && topSnapshot && item.snapshot_id == null
            ? { ...item, snapshot_id: topSnapshot }
            : item
        ));
      }
    }
    return null;
  }

  function parseJsonAnswerPayload(inputJson) {
    if (Array.isArray(inputJson)) return inputJson;
    if (inputJson && typeof inputJson === 'object') {
      const extracted = extractEntriesFromParsed(inputJson);
      if (extracted) return extracted;
      throw new Error('Định dạng JSON không hợp lệ. Cần mảng các object đáp án.');
    }
    const raw = String(inputJson || '').trim();
    if (!raw) throw new Error('Định dạng JSON không hợp lệ. Cần mảng các object đáp án.');

    // Pure JSON first: Gemini JSON mode returns it verbatim, and string values
    // (e.g. ESSAY code) may legitimately contain ``` fences that must not be
    // mistaken for answer blocks.
    try {
      const entries = extractEntriesFromParsed(JSON.parse(raw));
      if (entries) return entries;
    } catch (_pureError) {
      // Fall through to fenced / embedded extraction below.
    }

    // Only ```json (or untagged) fences are answer payloads. Other fences such
    // as ```python in explanations for code questions are prose, not answers:
    // the old regex captured "python\ndef ..." as block content and JSON.parse
    // then threw "Unexpected token 'p' ..." even with a valid ```json block after it.
    const fencedBlocks = [...raw.matchAll(/```([A-Za-z0-9_-]*)[ \t]*\r?\n?([\s\S]*?)\s*```/g)]
      .filter(match => {
        const lang = match[1].toLowerCase();
        return lang === '' || lang === 'json';
      })
      .map(match => match[2].trim())
      .filter(Boolean);
    if (fencedBlocks.length > 1) {
      const merged = [];
      for (const block of fencedBlocks) {
        try {
          const entries = extractEntriesFromParsed(JSON.parse(block));
          if (entries) merged.push(...entries);
        } catch (_blockError) {
          // Non-answer block (e.g. untagged prose fence); skip it and let
          // validation report any answers that are genuinely missing.
        }
      }
      if (merged.length) return merged;
    }

    let cleaned = fencedBlocks.length === 1 ? fencedBlocks[0] : raw;
    try {
      const direct = JSON.parse(cleaned);
      const entries = extractEntriesFromParsed(direct);
      if (entries) return entries;
      throw new Error('Định dạng JSON không hợp lệ. Cần mảng các object đáp án.');
    } catch (_directError) {
      const objMatch = cleaned.match(/\{\s*"(?:snapshot_id|answers)"[\s\S]*\}/);
      const arrayMatch = cleaned.match(/\[\s*\{[\s\S]*\}\s*\]/);
      const candidate = objMatch && (!arrayMatch || objMatch.index < arrayMatch.index) ? objMatch[0] : arrayMatch?.[0];
      if (!candidate) throw new Error('Định dạng JSON không hợp lệ. Cần mảng các object đáp án.');
      let parsed;
      try {
        parsed = JSON.parse(candidate);
      } catch (_candidateError) {
        throw new Error('Định dạng JSON không hợp lệ. Cần mảng các object đáp án.');
      }
      const entries = extractEntriesFromParsed(parsed);
      if (!entries) throw new Error('Định dạng JSON không hợp lệ. Cần mảng các object đáp án.');
      return entries;
    }
  }

  return {
    promptImageFiles,
    buildAIPrompt,
    splitPrompt,
    parseJsonAnswerPayload
  };
});
