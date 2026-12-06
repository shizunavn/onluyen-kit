/**
 * Live run feed over Server-Sent Events. One instance is shared by the app; the
 * dock and the runs screen both observe it.
 *
 * state = { run, lines, status }
 *   run    latest known run summary (active run, else most recent history)
 *   lines  at most 2000 { ts, stream: 'out'|'err', line } entries
 *   status 'idle' | 'streaming' | 'done'
 */

const MAX_LINES = 2000;

export function createRunFeed({ api, onUpdate } = {}) {
  const state = { run: null, lines: [], status: 'idle' };
  const listeners = new Set();

  let source = null;
  let attachId = null;
  let refreshPromise = null;

  function emit() {
    if (typeof onUpdate === 'function') {
      try {
        onUpdate(state);
      } catch (error) {
        report(error);
      }
    }
    for (const listener of Array.from(listeners)) {
      try {
        listener(state);
      } catch (error) {
        report(error);
      }
    }
  }

  function subscribe(listener) {
    if (typeof listener !== 'function') return () => {};
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  function closeSource() {
    if (source) {
      source.close();
      source = null;
    }
  }

  function attach(id) {
    if (!id) return state;
    if (source && attachId === id) return state;
    closeSource();
    attachId = id;
    state.lines = [];
    state.status = 'streaming';
    emit();

    if (typeof EventSource === 'undefined') {
      state.status = 'idle';
      emit();
      return state;
    }

    const es = new EventSource(`/api/runs/${encodeURIComponent(id)}/stream`, {
      withCredentials: true,
    });
    source = es;

    es.addEventListener('log', (event) => {
      if (source !== es) return;
      const entry = parseLog(event.data);
      if (!entry) return;
      state.lines.push(entry);
      if (state.lines.length > MAX_LINES) {
        state.lines.splice(0, state.lines.length - MAX_LINES);
      }
      emit();
    });

    es.addEventListener('status', (event) => {
      if (source !== es) return;
      const run = parseJson(event.data);
      if (run && typeof run === 'object') state.run = run;
      state.status = 'streaming';
      emit();
    });

    es.addEventListener('done', (event) => {
      if (source !== es) return;
      const run = parseJson(event.data);
      if (run && typeof run === 'object') state.run = run;
      state.status = 'done';
      closeSource();
      emit();
    });

    es.onerror = () => {
      if (source !== es) return;
      if (es.readyState === 2) {
        state.status = state.run ? 'done' : 'idle';
        closeSource();
        emit();
      }
    };

    return state;
  }

  function refresh() {
    if (refreshPromise) return refreshPromise;
    refreshPromise = doRefresh().finally(() => {
      refreshPromise = null;
    });
    return refreshPromise;
  }

  async function doRefresh() {
    const payload = await api.apiGet('/api/runs');
    const runs = Array.isArray(payload?.runs) ? payload.runs : [];
    const active = payload?.active && typeof payload.active === 'object' ? payload.active : null;
    const latest = active || runs[0] || null;

    if (!latest) {
      closeSource();
      attachId = null;
      state.run = null;
      state.lines = [];
      state.status = 'idle';
      emit();
      return state;
    }

    const previousId = state.run?.id ?? null;
    state.run = latest;
    if (latest.id !== previousId) {
      state.lines = [];
      if (!active) state.status = 'done';
    }

    if (active) {
      if (attachId !== active.id || !source) {
        return attach(active.id);
      }
      state.status = 'streaming';
      emit();
      return state;
    }

    closeSource();
    attachId = null;
    state.status = 'done';
    emit();
    return state;
  }

  function close() {
    closeSource();
    attachId = null;
    if (state.status === 'streaming') {
      state.status = state.run ? 'done' : 'idle';
      emit();
    }
  }

  return { state, attach, refresh, subscribe, close };
}

function parseLog(raw) {
  if (typeof raw !== 'string' || raw === '') return null;
  const data = parseJson(raw);
  if (data && typeof data === 'object' && typeof data.line === 'string') {
    return {
      ts: data.ts ?? null,
      stream: data.stream === 'err' ? 'err' : 'out',
      line: data.line,
    };
  }
  if (data === null) {
    return { ts: null, stream: 'out', line: raw };
  }
  return null;
}

function parseJson(raw) {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function report(error) {
  if (typeof console !== 'undefined' && typeof console.error === 'function') {
    console.error(error);
  }
}
