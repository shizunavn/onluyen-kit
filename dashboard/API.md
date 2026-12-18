# OnluyenKit Dashboard — frozen contract

Local-only operator console for `cli/bulk-runner.js`. No framework, no bundler, no npm
runtime dependency. Node built-ins only (`node:http`, `node:fs`, `node:child_process`, ...).

Layout:

```
cli/dashboard/index.js       bootstrap, args, token, listen(127.0.0.1), startDashboard() export
cli/dashboard/http.js        router, auth, origin check, JSON body, CSP, error mapping
cli/dashboard/static.js      safe static file serving from dashboard/
cli/dashboard/readers.js     accounts, config, links, tests+cache, logs, state
cli/dashboard/run-manager.js spawn/stop runner child, ring buffer, SSE fan-out
cli/dashboard/redact.js      redact(text) — secrets never reach the browser
dashboard/                   static UI (NOT shipped in the .crx; pack-crx.js is a whitelist)
dashboard/package.json       {"type":"module"} so browser ESM files are also node-importable
```

`cli/dashboard/*` are CommonJS (`require`). `dashboard/assets/js/**` are native ES modules
(`import`/`export` with explicit `.js` extensions).

Hard rules for every UI module: no `document`/`window` access at import time (only inside
functions), no `innerHTML` with data, no inline `style="..."` attributes or `<style>` blocks
(CSP `style-src 'self'`; CSSOM assignment like `el.style.width = '5%'` is fine), no external
URLs, no dependency added.

## HTTP

Bind `127.0.0.1` only. Token is `crypto.randomBytes(32).toString('hex')`.

- `GET /?token=<t>` (matching) → `302 /` with `Set-Cookie: olk_dash=<t>; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200`.
- Missing/invalid token or cookie → `401 text/html` ("Không có quyền truy cập…").
- Every request with a valid session but `Origin` header not equal to `http://127.0.0.1:<port>`
  (or absent, for same-origin GETs) → `403`. `Sec-Fetch-Site: cross-site` → `403`.
- Headers on every response: `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`,
  `Referrer-Policy: no-referrer`, and
  `Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`.
- JSON body cap 1 MiB → `413`.
- Errors: `{ ok:false, error:{ code, message } }`, codes `UNAUTHORIZED 401`, `FORBIDDEN 403`,
  `NOT_FOUND 404`, `BAD_REQUEST 400`, `TOO_LARGE 413`, `RUN_ACTIVE 409`, `INTERNAL 500`.
  `message` is Vietnamese and safe to show.

`startDashboard({ port, token, root, replay })` → `Promise<{ url, token, port, server, close() }>`
so tests can run on `port: 0`. `node cli/dashboard/index.js [--port 7333] [--replay <log>] [--open]`.

## API

All payloads JSON. `run` = run summary, `null` when none.

```js
run = {
  id, startedAt, finishedAt|null,
  status: 'running'|'done'|'failed'|'stopped',
  dryRun, submit, mode: 'api'|'prompt'|'ask', headless,
  concurrency, accounts: [alias], linkCount,
  exitCode|null, counts: { ok, skipped, failed }|null, logName|null
}
```

- `GET /api/state` → `{ ok, generatedAt, node:{version}, chrome:{path|null,source}, vault:{exists,keyProtection,accountCount,enabledCount}, cache:{testCount,promptCount}, config, links:{file,count}, counts:{logs, submissions7d:[{date,count}]}, active }`
- `GET /api/accounts` → `{ ok, accounts:[ publicAccountView ] }` — never passwords.
- `POST /api/accounts` `{username,password,alias?,note?}` → `{ ok, account, action:'added'|'updated' }`.
- `POST /api/accounts/import` `{text}` (`user:pass:alias` or `user|pass|alias` per line) → `{ ok, added, updated, skipped, accounts }`.
- `PATCH /api/accounts/:selector` `{enabled:boolean}` → `{ ok, account }`.
- `DELETE /api/accounts/:selector` → `{ ok, removed }`.
- `POST /api/accounts/verify` `{accounts:[selector]}` → `202 { ok, verification }`; `409 RUN_ACTIVE` while one runs.
  Spawns `node cli/accounts.js verify --account a,b --headless --concurrency 2`.
- `GET /api/accounts/verify` → `{ ok, verification:{ running, startedAt, finishedAt, exitCode, lines:[{ts,stream,line}], summary } }`
  (`lines` capped 500, redacted; `summary` is the last `Kết quả kiểm tra đăng nhập:` line or null).
- `GET /api/tests` → `{ ok, links:{file,count,lines:[string]}, tests:[{ url, testId, title|null, cache:{exists,questionCount,answerCount,updatedAt}|null, match:{ok,count,readyCount,issues:[{number,code,status,reason}]}|null }] }`
  (merge `bulk-tests.txt` order + `cache/tests/<testId>.json` + `cache/onluyen-match-report.json`.)
- `GET /api/links` → `{ ok, file, text }`; `PUT /api/links` `{text}` → `{ ok, file, count, added, removed, duplicates, invalid:[{line,reason}] }`.
  Replace semantics: the textarea is the file. Comment lines (`#`) and their order are preserved; invalid lines are
  dropped and reported; duplicates inside the text are dropped and counted.
  Valid line = `https://app.onluyen.vn/...` with a 24-hex test id (accept `test/<id>`, `test/practice/<id>`, one URL per line, `#` comments ignored).
- `GET /api/config` → `{ ok, config, limits }`; `config = {headless, concurrency, prescan, prescanConcurrency, mode, apiTimeoutSec, submissionTargets, geminiKeyCount}`.
  `PUT /api/config` `{config}` → `{ ok, config, warnings }`. `geminiApiKeys` in
  `config.json` is preserved and never returned. Clamp `concurrency`/`prescanConcurrency` to `1..8`,
  `apiTimeoutSec` `5..600`, `mode` to `api|prompt|ask`.
  `submissionTargets` accepts `{time: {minMinutes, jitterMinutes} | null, score: {target, jitter} | null}`.
  An omitted group inherits the saved value. A null group disables it. Score values accept decimals from 0 to 10.
- `POST /api/cache/clear` `{confirm:"XOA"}` → `{ ok, removed:{tests,prompts,temp,reports} }`; deletes only
  `cache/tests/*.json`, `cache/prompts/*`, `cache/dashboard/*` and `cache/onluyen-match-report.json`
  (never credentials, logs or config). Missing `confirm` → `400`.
- `GET /api/logs` → `{ ok, logs:[{name,createdAt,total,ok,failed,submitted,skipped,gradingPending,scored,averageScore,pendingScores}] }`  (only `^bulk-[\dTZ.\-]+\.json$`, newest first).
  `averageScore` is the mean of rows that already have a real score; `pendingScores` counts submitted or account-cache rows still missing one.
- `GET /api/logs/:name` → `{ ok, name, rows:[{accountAlias,url,testId,ok,skipped,reason,questions,score,submitted,gradingPending,model}] }`.
  Rows with a submission plan may include `estimatedScore`, `plannedSeconds` and `elapsedSeconds`.
- `GET /api/scores/refresh` → `{ ok, refresh:{running,startedAt,finishedAt,exitCode,lines,summary,logNames} }`
  (lines capped 500, redacted; `summary` is the last `Kết quả cập nhật điểm:` line or null).
- `POST /api/scores/refresh` `{logs?:[name]}` → `202 { ok, refresh }`; `409 RUN_ACTIVE` while one runs.
  Spawns `node cli/score-refresh.js --headless --concurrency 2 [--log a,b]`. After a run with pending
  scores finishes, the dashboard schedules the same refresher automatically (best effort, two attempts).
- `GET /api/runs` → `{ ok, runs:[run], active:run|null }`.
- `POST /api/runs` `{ accounts?:[alias], links?:[url], mode?, dryRun?=true, submit?=false, confirm?, concurrency?, prescan?, headless?, submissionTargets? }`
  → `202 { ok, run }`. `submit:true` requires `confirm === "NOP"` else `400`. `409 RUN_ACTIVE` when one runs.
  Spawns: `process.execPath cli/bulk-runner.js --links <file> --mode <m> --concurrency <n> [--headless] [--dry-run|--submit] [--account a,b | --all-accounts] [--no-paste]`
  (`--no-paste` whenever mode is `ask`, so a piped stdin never blocks). Child stdin is a pipe, cwd = repo root.
  Resolved submission targets are passed to the child as CLI flags and returned on the run.
- `POST /api/runs/:id/stop` → `{ ok, run }`; SIGINT, then `taskkill /PID <pid> /T /F` after 10 s.
- `GET /api/runs/:id/stream` → SSE: `retry: 2000`, replay last 500 buffered lines, then
  `event: log` `data: {"ts","stream":"out"|"err","line"}`, `event: status` `data: run`,
  `event: done` `data: run`, comment `: ping` every 15 s. Unknown/other id → `event: done` with `null`.

Every line that leaves the server passes `redact()` (Gemini `AIza…`, `AQ.…`, `sk-…`, `Bearer …`,
`password` fields). Server never reads `vault/` contents beyond `publicAccountView`.

## Screen module contract

`dashboard/assets/js/screens/registry.js`:

```js
export const screens = [
  { id, title, icon, module: 'assets/js/screens/<id>.js', css: 'assets/css/screens/<id>.css' }
];
```
ids in order: `overview, runs, accounts, tests, results, settings`. All six files exist.

Each screen file:

```js
export const meta = { id: 'overview', title: 'Tổng quan', icon: '◧' };
export function mount(root, ctx) { /* build DOM into root */ return { unmount() {} }; }
```

`root` is an empty `<section role="region" aria-labelledby=…>`. `ctx`:

```js
ctx = {
  go(id),                       // navigate
  api,                          // assets/js/api.js namespace
  feed,                         // assets/js/stream.js createRunFeed instance: { state, subscribe, attach, refresh }
  format,                       // assets/js/format.js namespace
  components,                   // namespace of components/*.js
  toast(msg, kind),             // kind: 'ok'|'warn'|'danger'|'info'
  refresh(),                    // re-render current screen
  config, state                 // last GET /api/state payload
}
```

Screens own only their two files + their own CSS file. Never edit `app.js`, `registry.js`,
shared CSS, components or the server. CSS file may only use tokens and `.olk-*` classes plus
its own `.screen-<id>__*` BEM names.

`app.js` behaviour: hash router `#/<id>` (default `overview`), rail nav with `aria-current="page"`,
skip link, `#view` container, `#dock` persistent run dock, per-screen `<link>` injection from
`registry.js`, toasts in `#toasts`, one global `RunFeed`, `?dev=1` loads
`assets/js/fixtures/dev-fixtures.js` and swaps `api` reads for fixtures (never on by default).

## Data layer

`assets/js/api.js` — `apiGet(path)`, `apiPost(path, body)`, `apiPut(path, body)`,
`apiPatch(path, body)`, `apiDelete(path)`, `ApiError` (`err.code`, `err.message`). Non-2xx →
throw `ApiError` with the server's `error.message`.

`assets/js/stream.js` — `createRunFeed({ api, onUpdate })`:

```js
feed.state      // { run, lines:[{ts,stream,line}], status:'idle'|'streaming'|'done' }
feed.refresh()  // GET /api/runs; attach if active
feed.attach(id) // open EventSource, replace lines
feed.subscribe(fn) // returns unsubscribe; called on every state change
feed.close()
```

`assets/js/format.js` — `fmtDate(iso)`, `fmtTime(iso)`, `fmtDuration(ms)`, `fmtNumber(n)`,
`fmtPercent(part,total)`, `truncate(s,n)`, `testIdFromUrl(url)`, `accountInitial(alias)`,
`statusLabel(run)`, `bytes(n)`.

`assets/js/export.js` — `downloadCsv(filename, columns, rows)`, `downloadJson(filename, value)`,
`toCsv(columns, rows)` (pure, unit-testable, CRLF, quoted when needed).

`assets/js/store.js` — `createStore(initial)` → `{ get, set, subscribe }`.

## Components (`assets/js/components/*.js`, `export` named factories)

- `dom.js` — `h(tag, attrs, ...children)`: DOM factory. `attrs`: `class`, `text`, `html` **not**
  supported, `on:<event>`, `data-*`, `aria-*`, `role`, `type`, `value`, booleans. Text children are
  text nodes.
- `table.js` — `createTable({ columns:[{key,label,align?,render?(row)}], rows, rowKey, empty, caption?, onRowClick? })` → `{ el, update(rows) }`. Real `<table>`, `<th scope="col">`, `<caption class="olk-sr-only">` when `caption`.
- `drawer.js` — `openDrawer({ title, body, actions:[{label,kind,onClick}] })` → `{ close() }`; focus trap, `Esc` closes, `role="dialog" aria-modal="true"`.
- `dialog.js` — `confirmDialog({ title, message, confirmLabel, danger?, requireText? })` → `Promise<boolean>` (typing must match `requireText`).
- `toast.js` — `toast(message, kind)` mounts into `#toasts` (`role="status" aria-live="polite"`).
- `skeleton.js` — `skeletonRows(count)`; `emptyState({title, hint, action})`.
- `progress.js` — `createProgress({ value, max, label })` → `{ el, set(value,max) }`.
- `bullet.js` — `createBulletBar({ label, value, max, targetText })` → `{ el }` (number + target text beside the bar, never colour alone).
- `chart.js` — `sparkline({ points:[{label,value}], ariaLabel })` → `<svg>` element, no library.

## Design tokens (`assets/css/tokens.css`, dark only)

```
--bg #070B12  --surface #0C1320  --raised #111A2B  --border #22304A
--text #E8EEF9  --muted #8AA0BF  --accent #4C8DFF  --accent-strong #2F6FE0
--on-accent #04101F  --ok #22C55E  --warn #F59E0B  --danger #EF4444
--fs-11 11px --fs-12 12px --fs-13 13px --fs-15 15px --fs-20 20px --fs-28 28px
--sp-1 4px --sp-2 8px --sp-3 12px --sp-4 16px --sp-5 24px --sp-6 32px
--radius-sm 8px --radius-md 12px --shadow-1 --shadow-2 --focus-ring
--font-ui: "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif
--font-mono: ui-monospace, "Cascadia Mono", Consolas, monospace
```

No downloaded webfonts (CSP `'self'`, no font CDN in this network); system stack only, with
tabular numerals for IDs/timestamps/durations. `color-scheme: dark`.

Shared classes: `.olk-shell .olk-rail .olk-nav .olk-main .olk-header .olk-card .olk-card__title
.olk-table .olk-badge .olk-badge--ok/--warn/--danger .olk-btn .olk-btn--primary/--danger/--ghost
.olk-field .olk-input .olk-select .olk-switch .olk-empty .olk-error .olk-skeleton .olk-progress
.olk-drawer .olk-dialog .olk-toasts .olk-dock .olk-lane .olk-tick .olk-log .olk-chip .olk-kpi
.olk-bullet .olk-sr-only .olk-mono`.

Breakpoints: 360 / 768 / 1280. Tables collapse to stacked cards below 768. Everything reachable
by keyboard, visible `:focus-visible` ring, `prefers-reduced-motion` honoured.

UI copy is Vietnamese; code, identifiers and this document are English.
