const state = {
  tab: null,
  page: null,
  status: null,
  databaseContext: null,
  exportAdvice: null
};

const $ = id => document.getElementById(id);

const STORE_PAID   = 'onluyen_paid_keys';
const STORE_FREE   = 'onluyen_free_keys';
const STORE_STATES = 'onluyen_key_states';
const STORE_SAVED_DB = 'onluyen_saved_db';
const STORE_BOT_RUN = 'onluyen_bot_run';

const botRunKey = examKey => `${STORE_BOT_RUN}:${examKey}`;

async function copyText(text) {
  const value = String(text ?? '');
  try {
    await navigator.clipboard.writeText(value);
    return;
  } catch (_error) {
    // WebKit (Orion iOS) mất user activation sau await: dùng textarea + execCommand.
  }
  const area = document.createElement('textarea');
  area.value = value;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.top = '-1000px';
  area.style.opacity = '0';
  document.body.appendChild(area);
  area.select();
  area.setSelectionRange(0, area.value.length);
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } finally {
    area.remove();
  }
  if (!ok) throw new Error('Không sao chép được vào clipboard. Hãy giữ nút lâu hơn rồi thử lại.');
}

function savedDbStorageKey(url = state.tab?.url) {
  try {
    const parsed = new URL(url || '');
    const match = parsed.pathname.match(/^\/(?:school\/test|tests)\/(?:(?:step|docx|history|result)\/)?([^/]+)/)
      || parsed.pathname.match(/^\/practices\/([^/]+)/);
    const testId = match?.[1];
    return testId ? `${STORE_SAVED_DB}:${testId}` : STORE_SAVED_DB;
  } catch (_error) {
    return STORE_SAVED_DB;
  }
}

function keyPreview(k) {
  if (!k || k.length < 8) return k || '';
  return k.substring(0, 8) + '···' + k.slice(-4);
}

function isSupportedGeminiKey(value) {
  const key = String(value || '').trim();
  return /^(?:AIza|AQ\.)[A-Za-z0-9._~-]+$/.test(key);
}

function appendKeyItem(root, key, index, type) {
  const item = document.createElement('div');
  item.className = 'key-item';
  const label = document.createElement('span');
  const ordinal = document.createElement('b');
  ordinal.textContent = `#${index + 1}`;
  label.append(ordinal, document.createTextNode(` ${keyPreview(key)}`));
  const remove = document.createElement('span');
  remove.className = 'key-del';
  remove.dataset.type = type;
  remove.dataset.key = key;
  remove.textContent = '✕';
  item.append(label, remove);
  root.appendChild(item);
}

function showMessage(text, type = 'info') {
  const el = $('message');
  el.textContent = text;
  el.className = `message show ${type === 'error' ? 'error' : type === 'success' ? 'success' : ''}`;
  clearTimeout(showMessage.timer);
  showMessage.timer = setTimeout(() => { el.className = 'message'; }, 4000);
}

function verificationSummary(report) {
  if (!report?.verified?.length) return '';
  const snapshot = report.verified.filter(item => item.basis === 'snapshot').length;
  return ` Xác minh: ${report.verified.length - snapshot} theo cấu trúc, ${snapshot} theo snapshot/nguồn gốc.`;
}

function skippedSummary(skipped) {
  if (!skipped?.length) return '';
  const nums = skipped.map(item => `Câu ${item.number}`).join(', ');
  return ` Bỏ qua ${skipped.length} câu (${nums}).`;
}

function openAdvancedTools() {
  const details = $('advancedTools');
  if (details) details.open = true;
}

function showProgressError(error) {
  const text = error?.message || String(error);
  $('progressBox').className = 'progress-box show';
  $('progressBox').textContent = `❌ ${text}`;
  showMessage(text, 'error');
}

function exportAdviceReasons(advice) {
  if (!advice) return [];
  const reasons = [];
  if (advice.imageCount > 0) reasons.push(`có ${advice.imageCount} ảnh`);
  else if (advice.partial && advice.needDownload) reasons.push('có ảnh/audio trong đề');
  if (advice.audioCount > 0) reasons.push(`có ${advice.audioCount} audio`);
  if (advice.partCount > 1) reasons.push(`prompt dài chia ${advice.partCount} phần (Copy chỉ chép phần 1)`);
  return reasons;
}

function renderPromptExportHint(advice) {
  const hint = $('promptExportHint');
  const downloadBtn = $('btnDownloadPrompt');
  if (!hint || !downloadBtn) return;
  if (!advice?.known) {
    hint.className = 'export-hint';
    hint.textContent = 'ℹ️ Bấm Copy prompt — hệ thống sẽ báo rõ nếu đề có ảnh hoặc cần Tải file.';
    downloadBtn.classList.remove('btn-accent');
    return;
  }
  if (!advice.needDownload) {
    hint.className = 'export-hint ok';
    hint.textContent = '✅ Không cần tải file: Đề không ảnh và gọn 1 phần — chỉ cần Copy prompt.';
    downloadBtn.classList.remove('btn-accent');
    return;
  }
  const reasons = exportAdviceReasons(advice).join(' và ') || 'đề có ảnh hoặc quá dài';
  hint.className = 'export-hint warn';
  hint.textContent = `⚠️ Cần bấm "Tải file": Đề ${reasons}. Copy prompt không kèm file ảnh hoặc phần còn lại.`;
  downloadBtn.classList.add('btn-accent');
}

function setBusy(val) {
  document.querySelectorAll('button').forEach(b => {
    if (b.id !== 'btnStopBot') b.disabled = val;
  });
}

// ============================================================
// TAB CONTROLLER
// ============================================================
document.querySelectorAll('.tab-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
    document.querySelectorAll('.tab-pane').forEach(p => p.classList.remove('active'));
    btn.classList.add('active');
    const target = $(btn.dataset.tab);
    if (target) target.classList.add('active');
  });
});

// ============================================================
// COMMUNICATE WITH ONLUYEN TAB
// ============================================================
function isOnluyenUrl(url) {
  return /^https:\/\/app\.onluyen\.vn\//.test(url || '');
}

function isOnluyenExamUrl(url) {
  try {
    const { pathname } = new URL(url || '');
    return /^\/(?:school\/test|tests|practices)\//.test(pathname);
  } catch (_error) {
    return false;
  }
}

async function currentOnluyenTab() {
  const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (activeTab?.id && isOnluyenUrl(activeTab.url)) return activeTab;

  // On mobile browsers (Kiwi/Lemur) or detached popup tabs, the active tab is the popup itself.
  const queryMatches = async query => {
    try {
      const list = await chrome.tabs.query(query);
      return Array.isArray(list) ? list.filter(t => t?.id && isOnluyenUrl(t.url)) : [];
    } catch (_error) {
      return [];
    }
  };

  let candidates = await queryMatches({ url: 'https://app.onluyen.vn/*', currentWindow: true });
  if (!candidates.length) candidates = await queryMatches({ url: 'https://app.onluyen.vn/*' });
  if (!candidates.length) return null;

  if (state.tab?.id) {
    const sameTab = candidates.find(t => t.id === state.tab.id);
    if (sameTab) return sameTab;
  }

  candidates.sort((a, b) => {
    const examDiff = Number(isOnluyenExamUrl(b.url)) - Number(isOnluyenExamUrl(a.url));
    if (examDiff !== 0) return examDiff;
    return (b.lastAccessed || 0) - (a.lastAccessed || 0);
  });
  return candidates[0];
}

function isThiExamUrl(url) {
  return /^https:\/\/thi\.onluyen\.vn\/exam-school\//.test(url || '');
}

function sendTabMessageWithTimeout(tabId, payload, timeoutMs) {
  let timer;
  try {
    const pending = chrome.tabs.sendMessage(tabId, payload);
    const request = pending && typeof pending.then === 'function' ? pending : Promise.resolve(pending);
    return Promise.race([
      request.catch(error => {
        const message = String(error?.message || error || '');
        if (/Receiving end does not exist|Could not establish connection/i.test(message)) {
          throw new Error('Chưa kết nối được trang thi — hãy tải lại tab thi (F5).');
        }
        throw new Error(message || 'Không gửi được yêu cầu tới trang thi.');
      }),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Trang thi không phản hồi — hãy tải lại tab thi (F5).')), timeoutMs);
      })
    ]).finally(() => clearTimeout(timer));
  } catch (error) {
    clearTimeout(timer);
    return Promise.reject(error);
  }
}

let thiExamPingBusy = false;

async function updateThiExamSection() {
  const section = $('thiExamSection');
  const status = $('thiExamStatus');
  if (!section || !status) return;
  let tab = null;
  try {
    const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (activeTab?.id && isThiExamUrl(activeTab.url)) tab = activeTab;
  } catch (_error) {
    tab = null;
  }
  if (!tab) {
    section.hidden = true;
    return;
  }
  section.hidden = false;
  if (thiExamPingBusy) return;
  thiExamPingBusy = true;
  try {
    const res = await sendTabMessageWithTimeout(tab.id, { action: 'EXAM_SCHOOL_PING' }, 1500);
    if (!res?.ok) throw new Error(res?.error || 'Trang thi chưa sẵn sàng.');
    const route = res.route || {};
    const parts = [];
    if (route.kind && route.kind !== 'unknown') parts.push(`route ${route.kind}`);
    if (route.testId) parts.push(`testId ${route.testId}`);
    const monitor = res.debugMonitor === true
      ? ''
      : ' ⚠️ Chưa bật debug_monitor — tải lại trang (F5) trước khi bấm Bắt đầu.';
    status.textContent = `Đã kết nối form thi${parts.length ? ` · ${parts.join(' · ')}` : ''}.${monitor}`;
  } catch (error) {
    status.textContent = error?.message || 'Chưa kết nối được trang thi — hãy tải lại tab thi (F5).';
  } finally {
    thiExamPingBusy = false;
  }
}

function runtimeSendMessage(message) {
  try {
    const pending = chrome.runtime.sendMessage(message);
    return pending && typeof pending.then === 'function' ? pending : Promise.resolve(pending);
  } catch (error) {
    return Promise.reject(error);
  }
}

function readExtensionVersion() {
  try {
    return chrome.runtime.getManifest?.().version || null;
  } catch (_error) {
    return null;
  }
}

async function reinjectContentScripts(tabId) {
  const files = chrome.runtime.getManifest()?.content_scripts?.[0]?.js || [];
  if (!files.length || !chrome.scripting?.executeScript) return false;
  try {
    await chrome.scripting.executeScript({ target: { tabId }, files });
    return true;
  } catch (_error) {
    return false;
  }
}

async function sendMessageToTab(tabId, payload) {
  try {
    return await chrome.tabs.sendMessage(tabId, payload);
  } catch (error) {
    // Orion iOS: content script có thể chưa chạy tới tab đang mở -> tự tiêm lại 1 lần.
    if (!(await reinjectContentScripts(tabId))) throw error;
    return await chrome.tabs.sendMessage(tabId, payload);
  }
}

async function sendToPage(message, timeoutMs = ['OL_CALL_AI_SOLVE', 'OL_GET_AI_PROMPT', 'OL_LOAD_DATABASE', 'OL_VALIDATE_DATABASE', 'OL_START_BOT', 'OL_RESUME_BOT'].includes(message.action) ? 600000 : 15000) {
  if (!state.tab?.id) throw new Error('Không tìm thấy tab Onluyen đang mở.');
  const tabId = state.tab.id;
  const examKey = state.status?.examKey;
  let response;
  let timer;
  try {
    response = await Promise.race([
      sendMessageToTab(tabId, { ...message, examKey }).catch(() => {
        throw new Error('Chưa kết nối được trang. Hãy tải lại tab Onluyen (F5).');
      }),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(
          message.action === 'OL_LOAD_DATABASE'
            ? 'Trang không phản hồi khi nạp JSON. Hãy tải lại tab Onluyen (F5) rồi mở lại tiện ích.'
            : 'Trang không phản hồi yêu cầu. Hãy tải lại tab Onluyen (F5) rồi mở lại tiện ích.'
        )), timeoutMs);
      })
    ]);
  } finally {
    clearTimeout(timer);
  }
  if (message.action !== 'OL_PING') {
    const currentTab = await currentOnluyenTab();
    if (currentTab?.id !== tabId || (examKey && savedDbStorageKey(currentTab.url) !== examKey)) {
      throw new Error('Đã chuyển sang bài khác. Tiện ích đang cập nhật đề hiện tại.');
    }
  }
  return response;
}

async function renderResumeBanner(examKey, botRunning) {
  const banner = $('resumeBanner');
  const text = $('resumeText');
  const resumeBtn = $('btnResumeBot');
  if (!banner || !text || !resumeBtn) return;
  const hide = () => { banner.className = 'resume-banner'; };
  if (!examKey || botRunning) return hide();
  const key = botRunKey(examKey);
  let record = null;
  try {
    record = (await chrome.storage.local.get(key))[key] || null;
  } catch (_error) {
    return hide();
  }
  if (!record || !record.total) return hide();
  if (record.done) {
    // Giữ bản ghi tới khi người dùng bấm "Bỏ qua": xoá ngay sẽ làm banner biến mất ở lần poll kế tiếp.
    text.textContent = `Lần chạy trước: ${record.text || `đã xử lý ${record.total} câu.`}`;
    resumeBtn.hidden = true;
  } else if (Number(record.nextIndex) > 1) {
    text.textContent = `Phiên trước dừng ở câu ${record.nextIndex}/${record.total}. Bấm "Tiếp tục" để chạy tiếp từ câu ${record.nextIndex}, hoặc "Bỏ qua" để bắt đầu lại từ đầu.`;
    resumeBtn.hidden = false;
  } else {
    return hide();
  }
  banner.className = 'resume-banner show';
}

async function updateBotStatus() {
  state.tab = await currentOnluyenTab();
  if (!state.tab) {
    $('statusDot').className = 'dot bad';
    $('statusText').textContent = 'Tab hiện tại không phải app.onluyen.vn';
    renderPromptExportHint(null);
    $('resumeBanner').className = 'resume-banner';
    return;
  }

  try {
    const pingPayload = { action: 'OL_PING' };
    if (state.status?.examKey && state.status?.dbRevision !== undefined) {
      pingPayload.knownExamKey = state.status.examKey;
      pingPayload.knownDbRevision = state.status.dbRevision;
    }
    const res = await sendToPage(pingPayload);
    if (!res) return;
    state.status = res;
    const databaseContext = `${state.tab.id}:${res.examKey || savedDbStorageKey(res.url)}`;
    if (state.databaseContext !== databaseContext) {
      state.databaseContext = databaseContext;
      state.exportAdvice = null;
      state.tab.url = res.url || state.tab.url;
      $('txtDatabase').value = res.databaseJson && res.databaseJson !== '[]' ? res.databaseJson : '';
      $('progressBox').className = 'progress-box';
      $('progressBox').textContent = '';
    }
    if (res.exportAdvice?.known) state.exportAdvice = res.exportAdvice;
    renderPromptExportHint(res.exportAdvice?.known ? res.exportAdvice : state.exportAdvice);

    $('statusDot').className = 'dot ok';
    $('statusText').textContent = `Đã kết nối · ${res.route || 'Bài kiểm tra'}`;

    const pageVersion = res.version;
    const extensionVersion = readExtensionVersion();
    const stalePage = Boolean(extensionVersion) && pageVersion !== extensionVersion;
    if (stalePage) {
      $('statusDot').className = 'dot bad';
      $('statusText').textContent = `${$('statusText').textContent} — cần tải lại trang`;
      showMessage(
        `Extension ${extensionVersion} đã cài nhưng tab Onluyen vẫn chạy code cũ${pageVersion ? ` (${pageVersion})` : ''}. Tải lại tab để nạp bản mới.`,
        'error'
      );
    }

    $('qCountPill').textContent = `${res.qCount || 0} câu`;
    $('apiStatusPill').textContent = res.hasApiData ? '🟢 API: Đã bắt trọn đề' : '🟡 DOM: Chờ dữ liệu';
    $('apiStatusPill').className = `pill ${res.hasApiData ? 'green' : ''}`;
    $('dbStatusPill').textContent = `DB: ${res.dbSize || 0} đáp án`;

    if (res.botRunning) {
      $('progressBox').className = 'progress-box show';
      if (!$('progressBox').textContent) {
        $('progressBox').textContent = 'Bot đang tự động điền đáp án...';
      }
    }
    await renderResumeBanner(res.examKey, res.botRunning);
  } catch (err) {
    $('statusDot').className = 'dot warn';
    $('statusText').textContent = 'Chờ tải trang Onluyen (F5)...';
    $('resumeBanner').className = 'resume-banner';
  }
}

// ============================================================
// CHẾ ĐỘ 1: PROMPT CHO AI NGOÀI & DATABASE
// ============================================================
$('btnCopyResultAnswers').addEventListener('click', async () => {
  setBusy(true);
  try {
    const res = await sendToPage({ action: 'OL_GET_HISTORY_ANSWERS' });
    if (!res?.ok) throw new Error(res?.error || 'Không đọc được đáp án từ trang Kết quả.');
    await copyText(res.json);
    $('txtDatabase').value = res.json;
    showMessage(`Đã lấy và sao chép ${res.count} đáp án đúng!`, 'success');
  } catch (e) {
    showMessage(e.message, 'error');
  } finally {
    setBusy(false);
  }
});

async function runPromptExport(onReady) {
  setBusy(true);
  $('progressBox').className = 'progress-box show';
  $('progressBox').textContent = 'Đang đọc đủ đề và các phương án để tạo prompt...';
  try {
    const res = await sendToPage({ action: 'OL_GET_AI_PROMPT' });
    if (!res?.ok) throw new Error(res?.error || 'Không tạo được prompt.');
    await onReady(res);
  } catch (e) {
    showProgressError(e);
  } finally {
    setBusy(false);
  }
}

$('btnCopyPrompt').addEventListener('click', () => runPromptExport(async res => {
  await copyText(res.parts?.[0] || res.prompt);
  const imageCount = res.images?.length || 0;
  const audioCount = res.audios?.length || 0;
  const partCount = res.parts?.length || 1;
  const advice = { known: true, needDownload: imageCount > 0 || audioCount > 0 || partCount > 1, imageCount, ...(audioCount ? { audioCount } : {}), partCount };
  state.exportAdvice = advice;
  renderPromptExportHint(advice);

  if (advice.needDownload) {
    const reasons = exportAdviceReasons(advice).join(' và ');
    $('progressBox').className = 'progress-box show warn';
    $('progressBox').textContent = `⚠️ Đã tạo prompt cho ${res.count} câu (${partCount > 1 ? `đã chép phần 1/${partCount}` : 'đã chép chữ'}), nhưng BẠN CẦN BẤM "TẢI FILE" (${reasons}) để gửi đủ cho AI.`;
    showMessage(`Cần bấm "Tải file" vì đề ${reasons}!`, 'info');
  } else {
    $('progressBox').className = 'progress-box show';
    $('progressBox').textContent = `✅ Đã tạo prompt cho ${res.count} câu và chép vào clipboard (0 ảnh, 1 phần — KHÔNG cần tải file).`;
    showMessage(`Đã sao chép đủ ${res.count} câu — không cần tải file!`, 'success');
  }
}));

$('btnDownloadPrompt').addEventListener('click', () => runPromptExport(async res => {
  const parts = res.parts?.length ? res.parts : [res.prompt];
  const imageCount = res.images?.length || 0;
  const audioCount = res.audios?.length || 0;
  const advice = { known: true, needDownload: imageCount > 0 || audioCount > 0 || parts.length > 1, imageCount, ...(audioCount ? { audioCount } : {}), partCount: parts.length };
  state.exportAdvice = advice;
  renderPromptExportHint(advice);
  for (let i = 0; i < parts.length; i++) {
    const filename = parts.length > 1 ? `OnluyenKit-prompt-${i + 1}.txt` : 'OnluyenKit-prompt.txt';
    await download(filename, parts[i], 'text/plain;charset=utf-8', { saveAs: false });
  }
  const imageResults = await Promise.allSettled((res.images || []).map(image =>
    runtimeSendMessage({
      action: 'OL_DOWNLOAD_IMAGE',
      url: image.src,
      filename: image.filename
    }).then(result => {
      if (!result?.ok) throw new Error(result?.error || 'Không tải được ảnh.');
      return result;
    })
  ));
  const savedImages = imageResults.filter(result => result.status === 'fulfilled').length;
  const failedImages = imageResults.length - savedImages;
  const audioResults = await Promise.allSettled((res.audios || []).map(audio =>
    runtimeSendMessage({
      action: 'OL_DOWNLOAD_AUDIO',
      url: audio.src,
      filename: audio.filename
    }).then(result => {
      if (!result?.ok) throw new Error(result?.error || 'Không tải được audio.');
      return result;
    })
  ));
  const savedAudios = audioResults.filter(result => result.status === 'fulfilled').length;
  const failedAudios = audioResults.length - savedAudios;
  const partText = parts.length > 1 ? `${parts.length} file prompt` : 'file prompt (OnluyenKit-prompt.txt)';
  const imageText = res.images?.length ? ` và ${savedImages}/${res.images.length} ảnh` : '';
  const audioText = res.audios?.length ? ` và ${savedAudios}/${res.audios.length} audio` : '';
  const failedMedia = failedImages + failedAudios;
  $('progressBox').className = `progress-box show${failedMedia ? ' warn' : ''}`;
  $('progressBox').textContent = `✅ Đã tạo prompt cho ${res.count} câu và tải ${partText}${imageText}${audioText} vào Downloads.${failedMedia ? ` Không tải được ${failedImages} ảnh và ${failedAudios} audio; cần lấy lại tệp trước khi giải.` : ''}`;
  showMessage(
    failedMedia
      ? `Đã tải ${partText}; lưu được ${savedImages}/${imageResults.length} ảnh và ${savedAudios}/${audioResults.length} audio.`
      : `Đã tải ${partText}${imageText}${audioText} vào Downloads!`,
    failedMedia ? 'error' : 'success'
  );
}));

$('btnSaveDb').addEventListener('click', async () => {
  const text = $('txtDatabase').value.trim();
  if (!text) {
    showMessage('Vui lòng dán JSON đáp án vào ô trước.', 'error');
    return;
  }
  await updateBotStatus();
  setBusy(true);
  $('progressBox').className = 'progress-box show';
  $('progressBox').textContent = '📥 Đang nạp JSON...';
  try {
    const res = await sendToPage({ action: 'OL_LOAD_DATABASE', json: text });
    if (!res?.ok) throw new Error(res?.error || 'Lỗi nạp database.');
    const normalizedJson = res.json || text;
    if (!res.partial) {
      $('txtDatabase').value = normalizedJson;
      await chrome.storage.local.set({ [savedDbStorageKey()]: normalizedJson });
    } else {
      $('txtDatabase').value = text;
    }
    if (res.partial && res.skipped?.length) {
      const nums = res.skipped.map(item => `Câu ${item.number}`).join(', ');
      const hasExpiredSnapshot = res.skipped.some(item => item.code === 'SNAPSHOT_EXPIRED');
      const hint = hasExpiredSnapshot
        ? ' (Snapshot đã hết hạn do tải lại trang/extension — hãy bấm "Copy prompt" hoặc "Tải file" lại để lấy snapshot_id mới.)'
        : '';
      $('progressBox').className = 'progress-box show warn';
      $('progressBox').textContent = `⚠️ Đã nạp ${res.count}/${res.totalQuestions} câu (bỏ qua ${res.skipped.length} câu: ${nums}).${hint} Bấm "Bắt đầu tự điền" để làm các câu hợp lệ hoặc "Tải báo cáo lỗi" bên dưới để xem chi tiết.`;
      openAdvancedTools();
      showMessage(`Đã nạp ${res.count}/${res.totalQuestions} câu (bỏ qua ${res.skipped.length} câu).`, 'info');
    } else {
      $('progressBox').className = 'progress-box show';
      $('progressBox').textContent = `✅ Đã nạp ${res.count} câu vào Database.${verificationSummary(res.report)}`;
      showMessage(`Đã nạp thành công ${res.count} câu vào Database!`, 'success');
    }
    updateBotStatus();
  } catch (e) {
    showProgressError(e);
  } finally {
    setBusy(false);
  }
});

$('btnClearDb').addEventListener('click', async () => {
  $('txtDatabase').value = '';
  await chrome.storage.local.remove([STORE_SAVED_DB, savedDbStorageKey()]);
  await sendToPage({ action: 'OL_LOAD_DATABASE', json: '[]' }).catch(() => {});
  showMessage('Đã xóa Database đáp án.');
  updateBotStatus();
});

// ============================================================
// CHẾ ĐỘ 2: GỌI GEMINI API TRỰC TIẾP
// ============================================================
$('btnAiSolve').addEventListener('click', async () => {
  setBusy(true);
  $('progressBox').className = 'progress-box show';
  $('progressBox').textContent = '⏳ Đang gửi đề lên Gemini API và chờ AI phân tích...';
  try {
    const res = await sendToPage({ action: 'OL_CALL_AI_SOLVE' });
    if (!res?.ok) throw new Error(res?.error || 'Gemini API gặp lỗi.');

    const normalizedJson = res.json || res.rawText || '';
    $('txtDatabase').value = normalizedJson;
    await chrome.storage.local.set({ [savedDbStorageKey()]: normalizedJson });
    $('progressBox').className = `progress-box show${res.partial ? ' warn' : ''}`;
    $('progressBox').textContent = `✅ AI đã giải xong! Đã nạp ${res.dbCount}${res.totalQuestions ? `/${res.totalQuestions}` : ''} câu${res.imageCount ? ` cùng ${res.imageCount} ảnh` : ''} bằng model ${res.model} (${res.isPaid ? 'Paid Key' : 'Free Key'}).${skippedSummary(res.skipped)}`;
    showMessage(`Hoàn tất! AI giải được ${res.dbCount} câu hỏi.`, 'success');
    if (res.partial) openAdvancedTools();
    updateBotStatus();
  } catch (e) {
    showProgressError(e);
  } finally {
    setBusy(false);
  }
});

// ============================================================
// ĐỘNG CƠ TỰ ĐIỀN ĐÁP ÁN (AUTO CLICKER)
// ============================================================
$('btnStartBot').addEventListener('click', async () => {
  setBusy(true);
  try {
    const databaseText = $('txtDatabase').value.trim();
    await updateBotStatus();
    $('progressBox').className = 'progress-box show';
    $('progressBox').textContent = '🚀 Đang xác minh và bắt đầu tự điền...';
    const res = await sendToPage({ action: 'OL_START_BOT', ...(databaseText ? { json: databaseText } : {}) });
    if (!res?.ok) throw new Error(res?.error || 'Không thể khởi chạy bot.');
    if (!res.partial && res.json) $('txtDatabase').value = res.json;
    $('resumeBanner').className = 'resume-banner';
  } catch (e) {
    showProgressError(e);
  } finally {
    setBusy(false);
  }
});

$('btnResumeBot').addEventListener('click', async () => {
  setBusy(true);
  try {
    await updateBotStatus();
    $('progressBox').className = 'progress-box show warn';
    $('progressBox').textContent = '🚀 Đang tiếp tục phiên chạy trước...';
    const res = await sendToPage({ action: 'OL_RESUME_BOT' });
    if (!res?.ok) throw new Error(res?.error || 'Không thể tiếp tục phiên chạy trước.');
    if (res.json) $('txtDatabase').value = res.json;
    $('resumeBanner').className = 'resume-banner';
    $('progressBox').className = 'progress-box show';
    $('progressBox').textContent = `▶️ Tiếp tục từ câu ${res.resumedFrom || 1}...`;
  } catch (e) {
    showProgressError(e);
  } finally {
    setBusy(false);
  }
});

$('btnDismissResume').addEventListener('click', async () => {
  try {
    const examKey = state.status?.examKey;
    if (examKey) await chrome.storage.local.remove(botRunKey(examKey));
  } catch (_error) { /* bỏ qua */ }
  $('resumeBanner').className = 'resume-banner';
});

$('btnStopBot').addEventListener('click', async () => {
  try {
    await sendToPage({ action: 'OL_STOP_BOT' });
    $('progressBox').textContent = '⏹️ Đã dừng bot.';
    showMessage('Đã gửi lệnh dừng bot.');
  } catch (e) {
    showMessage(e.message, 'error');
  }
});

$('btnValidateDb').addEventListener('click', async () => {
  setBusy(true);
  try {
    await updateBotStatus();
    $('progressBox').className = 'progress-box show';
    $('progressBox').textContent = 'Đang đọc và kiểm tra toàn bộ đề...';
    const result = await sendToPage({ action: 'OL_VALIDATE_DATABASE', json: $('txtDatabase').value.trim() || undefined });
    if (!result?.ok) throw new Error(result?.error || 'Kiểm tra thất bại.');
    $('progressBox').textContent = `Đã kiểm tra đủ ${result.count} câu. Có thể tự điền.${verificationSummary(result.report)}`;
  } catch (error) { showProgressError(error); }
  finally { setBusy(false); }
});

$('btnMatchReport').addEventListener('click', async () => {
  try {
    const result = await sendToPage({ action: 'OL_GET_MATCH_REPORT' });
    if (!result?.ok) throw new Error(result?.error || 'Chưa có báo cáo.');
    await download('onluyen-match-report.json', JSON.stringify(result.report, null, 2), 'application/json;charset=utf-8');
  } catch (error) { showMessage(error.message, 'error'); }
});

// Xuất nhật ký từng câu của lần chạy bot gần nhất để xem nó dừng/bỏ qua ở đâu.
$('btnDebugLog').addEventListener('click', async () => {
  try {
    const result = await sendToPage({ action: 'OL_DEBUG_LOG' });
    if (!result?.ok) throw new Error(result?.error || 'Không đọc được nhật ký.');
    const text = result.text?.trim() || '(Chưa có nhật ký. Hãy chạy bot một lần rồi xuất lại.)';
    await download('onluyen-bot-debug.log', text, 'text/plain;charset=utf-8');
    $('progressBox').className = 'progress-box show';
    $('progressBox').textContent = `Đã xuất nhật ký: ${text === '(Chưa có nhật ký. Hãy chạy bot một lần rồi xuất lại.)' ? 'trống' : `${text.split('\n').length} dòng`}.`;
  } catch (error) { showMessage(error.message, 'error'); }
});

// Lắng nghe thông báo tiến độ từ content script
chrome.runtime.onMessage.addListener((message) => {
  if (message?.action === 'BOT_PROGRESS') {
    $('progressBox').className = 'progress-box show';
    $('progressBox').textContent = `⏳ ${message.text || ''}`;
  }
  if (message?.action === 'BOT_DONE') {
    const hasMissed = (message.skipped?.length || 0) + (message.failed?.length || 0) > 0;
    $('progressBox').className = `progress-box show${hasMissed ? ' warn' : ''}`;
    $('progressBox').textContent = `${hasMissed ? '⚠️' : '🎉'} ${message.text || 'Hoàn tất!'}`;
    if (hasMissed) openAdvancedTools();
    showMessage(message.text || 'Đã hoàn tất tự điền bài!', hasMissed ? 'info' : 'success');
  }
  if (message?.action === 'BOT_ERROR') {
    $('progressBox').className = 'progress-box show';
    $('progressBox').textContent = `❌ ${message.error || 'Lỗi bot'}`;
    showMessage(message.error || 'Lỗi khi chạy bot', 'error');
  }
});

// ============================================================
// QUẢN LÝ GEMINI KEY POOL (TAB 2)
// ============================================================
async function loadAndRenderKeys() {
  const data = await chrome.storage.local.get([STORE_PAID, STORE_FREE]);
  const paidKeys = data[STORE_PAID] || [];
  const freeKeys = data[STORE_FREE] || [];

  // Render Paid Keys
  const paidRoot = $('paidKeyList');
  paidRoot.replaceChildren();
  if (!paidKeys.length) {
    paidRoot.innerHTML = '<div style="color:var(--muted); font-size:10px;">Chưa có key trả phí nào.</div>';
  } else {
    paidKeys.forEach((key, idx) => appendKeyItem(paidRoot, key, idx, 'paid'));
  }

  // Render Free Keys
  const freeRoot = $('freeKeyList');
  freeRoot.replaceChildren();
  if (!freeKeys.length) {
    freeRoot.innerHTML = '<div style="color:var(--muted); font-size:10px;">Chưa có key miễn phí nào.</div>';
  } else {
    freeKeys.forEach((key, idx) => appendKeyItem(freeRoot, key, idx, 'free'));
  }

  // Gán sự kiện xóa key
  document.querySelectorAll('.key-del').forEach(el => {
    el.addEventListener('click', async () => {
      const type = el.dataset.type;
      const key = el.dataset.key;
      const storeKey = type === 'paid' ? STORE_PAID : STORE_FREE;
      const d = await chrome.storage.local.get(storeKey);
      const filtered = (d[storeKey] || []).filter(k => k !== key);
      await chrome.storage.local.set({ [storeKey]: filtered });
      loadAndRenderKeys();
      showMessage('Đã xóa key.', 'info');
    });
  });
}

$('btnAddPaidKey').addEventListener('click', async () => {
  const raw = $('txtPaidKeyInput').value.trim();
  if (!raw) return;
  const lines = raw.split(/[\r\n,; ]+/).map(s => s.trim()).filter(Boolean);
  const data = await chrome.storage.local.get(STORE_PAID);
  const existing = new Set(data[STORE_PAID] || []);
  let added = 0;
  for (const k of lines) {
    if (isSupportedGeminiKey(k) && !existing.has(k)) {
      existing.add(k);
      added++;
    }
  }
  await chrome.storage.local.set({ [STORE_PAID]: [...existing] });
  $('txtPaidKeyInput').value = '';
  loadAndRenderKeys();
  showMessage(`Đã thêm ${added} Paid Key hợp lệ.`, 'success');
});

$('btnAddFreeKey').addEventListener('click', async () => {
  const raw = $('txtFreeKeyInput').value.trim();
  if (!raw) return;
  const lines = raw.split(/[\r\n,; ]+/).map(s => s.trim()).filter(Boolean);
  const data = await chrome.storage.local.get(STORE_FREE);
  const existing = new Set(data[STORE_FREE] || []);
  let added = 0;
  for (const k of lines) {
    if (isSupportedGeminiKey(k) && !existing.has(k)) {
      existing.add(k);
      added++;
    }
  }
  await chrome.storage.local.set({ [STORE_FREE]: [...existing] });
  $('txtFreeKeyInput').value = '';
  loadAndRenderKeys();
  showMessage(`Đã thêm ${added} Free Key hợp lệ.`, 'success');
});

// ============================================================
// TAB 3: GHI CHÚ, XUẤT FILE (BẢO TOÀN TÍNH NĂNG CŨ)
// ============================================================
function safeFilename(value) {
  return String(value || 'onluyen')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'onluyen';
}

function pageToMarkdown(page) {
  const lines = [
    `# ${page.title}`,
    '',
    `- Nguồn: ${page.url}`,
    `- Loại trang: ${page.route}`,
    `- Thời điểm xuất: ${new Date(page.capturedAt).toLocaleString('vi-VN')}`,
    ''
  ];
  if (page.questions?.length) {
    lines.push('## Câu hỏi', '');
    for (const item of page.questions) lines.push(`### Câu ${item.number}`, '', item.text || item.prompt, '');
  } else {
    lines.push('## Nội dung', '', page.text || '_Không tìm thấy nội dung hiển thị._', '');
  }
  return lines.join('\n');
}

async function download(filename, content, mime, extra = {}) {
  try {
    const response = await runtimeSendMessage({
      action: 'OL_DOWNLOAD', filename, content, mime, saveAs: false, ...extra
    });
    if (response?.ok) return;
  } catch (_error) {
    // Orion iOS / thiếu downloads API: rơi xuống Blob bên dưới.
  }
  const name = String(filename).split('/').pop() || 'onluyen.txt';
  const blob = content instanceof Blob ? content : new Blob([content], { type: mime || 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

async function loadNote() {
  if (!state.page?.url) return;
  const key = `note:${state.page.url}`;
  const data = await chrome.storage.local.get(key);
  $('note').value = data[key]?.text || '';
  $('bookmark').textContent = data[key]?.bookmarked ? '★ Đã đánh dấu' : '☆ Đánh dấu';
}

async function saveNote(toggleBookmark = false) {
  if (!state.page?.url) throw new Error('Chưa có trang để lưu ghi chú.');
  const key = `note:${state.page.url}`;
  const existing = (await chrome.storage.local.get(key))[key] || {};
  const entry = {
    title: state.page.title,
    url: state.page.url,
    text: $('note').value.trim(),
    bookmarked: toggleBookmark ? !existing.bookmarked : Boolean(existing.bookmarked),
    updatedAt: Date.now()
  };
  await chrome.storage.local.set({ [key]: entry });
  $('bookmark').textContent = entry.bookmarked ? '★ Đã đánh dấu' : '☆ Đánh dấu';
  showMessage(toggleBookmark ? (entry.bookmarked ? 'Đã đánh dấu.' : 'Đã bỏ đánh dấu.') : 'Đã lưu ghi chú.');
}

async function collectPageData() {
  setBusy(true);
  try {
    const res = await sendToPage({ action: 'OL_COLLECT' });
    if (!res?.ok) throw new Error('Không thể đọc nội dung trang.');
    state.page = res.page;
    await loadNote();
  } finally {
    setBusy(false);
  }
}

$('refresh').addEventListener('click', () => {
  collectPageData().then(updateBotStatus).catch(e => showMessage(e.message, 'error'));
});

$('copyTutor').addEventListener('click', async () => {
  setBusy(true);
  try {
    const res = await sendToPage({ action: 'OL_TUTOR_PROMPT' });
    if (!res?.ok) throw new Error('Không tạo được prompt gợi ý.');
    await copyText(res.prompt);
    showMessage('Đã sao chép prompt gợi ý Socratic.', 'success');
  } catch (e) {
    showMessage(e.message, 'error');
  } finally {
    setBusy(false);
  }
});

$('exportMd').addEventListener('click', async () => {
  try {
    if (!state.page) await collectPageData();
    await download(`${safeFilename(state.page.title)}.md`, pageToMarkdown(state.page), 'text/markdown;charset=utf-8');
    showMessage('Đã xuất file Markdown.', 'success');
  } catch (e) { showMessage(e.message, 'error'); }
});

$('exportJson').addEventListener('click', async () => {
  try {
    if (!state.page) await collectPageData();
    await download(`${safeFilename(state.page.title)}.json`, JSON.stringify(state.page, null, 2), 'application/json;charset=utf-8');
    showMessage('Đã xuất file JSON.', 'success');
  } catch (e) { showMessage(e.message, 'error'); }
});

$('saveNote').addEventListener('click', () => saveNote(false).catch(e => showMessage(e.message, 'error')));
$('bookmark').addEventListener('click', () => saveNote(true).catch(e => showMessage(e.message, 'error')));

$('openFeedback').addEventListener('click', () => {
  document.querySelector('[data-tab="tabNotes"]').click();
  $('feedbackCard').scrollIntoView({ block: 'start' });
});

$('copyDiscord').addEventListener('click', async () => {
  try {
    await copyText('lam017367');
    showMessage('Đã sao chép Discord: lam017367.', 'success');
  } catch (e) { showMessage(e.message, 'error'); }
});

$('copyFeedback').addEventListener('click', async () => {
  try {
    const version = chrome.runtime.getManifest?.().version;
    const template = [
      'Báo lỗi OnluyenKit',
      `Phiên bản extension: ${version}`,
      'Trình duyệt và phiên bản: ',
      'Loại câu hỏi (MCQ / Đúng-Sai / Trả lời ngắn): ',
      '',
      'Các bước tái hiện:',
      '1. ',
      '2. ',
      '',
      'Kết quả mong đợi: ',
      'Kết quả thực tế / thông báo lỗi: ',
      'Ảnh minh họa (che thông tin cá nhân): ',
      '',
      'Không đính kèm API key, mật khẩu hoặc dữ liệu tài khoản.'
    ].join('\n');
    await copyText(template);
    showMessage('Đã sao chép mẫu. Điền nội dung rồi gửi qua kênh bạn chọn.', 'success');
  } catch (e) { showMessage(e.message, 'error'); }
});

// ============================================================
// FORM THI EXAM-SCHOOL
// ============================================================
$('btnOpenThiExam').addEventListener('click', () => {
  try {
    const pending = chrome.tabs.create({ url: chrome.runtime.getURL('exam.html') });
    if (pending && typeof pending.catch === 'function') {
      pending.catch(error => showMessage(error?.message || 'Không mở được form thi.', 'error'));
    }
  } catch (error) {
    showMessage(error?.message || 'Không mở được form thi.', 'error');
  }
});

chrome.tabs.onActivated?.addListener(() => { updateThiExamSection(); });

// ============================================================
// KHỞI ĐỘNG
// ============================================================
(async () => {
  // Nạp danh sách key
  await loadAndRenderKeys();

  // Kiểm tra trạng thái kết nối
  await updateBotStatus();
  updateThiExamSection();
  let pingTick = 0;
  setInterval(() => {
    pingTick++;
    if (state.status?.botRunning && pingTick % 3 !== 0) return;
    updateBotStatus();
    updateThiExamSection();
  }, 1000);
})();
