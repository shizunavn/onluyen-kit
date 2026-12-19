# AGENTS.md

Coding agent instructions for `OnluyenStudyHelper` (`OnluyenKit`). For feature/schema details, see `README.md` and `MATH_CONTENT.md`.

## Runtime & Layout Rules

- **Zero-Build Runtime:** Chrome MV3 extension + Node.js (`22.12+`) Puppeteer CLI (`cli/account-vault.js`, `cli/accounts.js`, `cli/bulk-runner.js`, `cli/menu.js`, `start.bat`) for `https://app.onluyen.vn/*`. No bundler or transpiler; never use ESM `import`/`export` or npm runtime dependencies in extension files (`core/`, `adapters/`, `math-content.js`, `content.js`, `inject.js`, `background.js`, `popup.js`). The local web dashboard (`cli/dashboard/*` CommonJS, `dashboard/assets/js/**` native ESM with `dashboard/package.json` `type: module`) is also zero-build with no new npm dependencies; it spawns `bulk-runner.js` as a child process, never `require`s it.
- **UMD & Strict Load Order:** Modules in `core/` and `adapters/` attach to `globalThis.OnluyenKit` in browsers and export CommonJS in Node. `manifest.json` (`content_scripts[0].js`) defines the strict runtime order (`core/*` -> `math-content.js` -> `adapters/*` -> `content.js`), which `cli/bulk-runner.js` and `tests/helpers/load-driver.js` load dynamically. Any added/renamed/removed runtime script must update `manifest.json` in dependency order.
- **UI & Worker:** Keep all `$('id')` selectors in `popup.js` synced with `popup.html` (`tests/smoke.test.js` checks this).

## Commands & Scoped Verification

Run from repo root (`CHROME_PATH` / `PUPPETEER_EXECUTABLE_PATH` required for Puppeteer suites when Chrome isn't auto-detected). On Windows PowerShell 5.1, chain commands with `;`, not `&&`.

- **While iterating (targeted):**
  - `core/matcher.js`, `core/content-extract.js`, `core/prompt-builder.js`: `node tests/math-content.test.js; node tests/source-prompt.test.js; node tests/resilience.test.js`
  - `adapters/*`, `content.js`, `popup.*`: `node tests/smoke.test.js; node tests/question-dom.test.js; node tests/preflight.test.js; node tests/docx.test.js`
  - `cli/*`: `node tests/cli.test.js`
  - `cli/dashboard/`, `dashboard/`: `node tests/dashboard.test.js` (no Chrome needed; temp root only)
- **Before finishing runtime/cross-cutting changes (`core/`, `adapters/`, `content.js`, `manifest.json`, `cli/`):** `npm test` (runs all 9 suites).
- **Interactive launcher / dry-run / pack:** `npm start` (or `start.bat` on Windows), `npm run dashboard` (or `start.bat dashboard`), `npm run bulk:dry` (only `--submit` submits tests), `npm run pack` (builds signed `.crx`/`.zip` in `dist/`; `.github/workflows/release.yml` publishes releases when pushing a `v*` tag matching `manifest.json` `version`).

## Non-Obvious Invariants

1. **Extension = Best-Effort; CLI `--submit` = Strict:** `validateDatabase`/`runAutoBot` defaults to `mode: 'bestEffort'` (skips/isolates bad questions, reports them in `BOT_DONE`, never clicks final Submit). `cli/bulk-runner.js` passes `strict: true` before `--submit`. In `runAutoBot`, `answerEntryForCurrentQuestion(qNumber)` must not fall back to `currentQuestionSourceId()` unless `currentQuestionMatches(qNumber)` holds.
2. **Identity-First Matching (`core/matcher.js` & `cli/bulk-runner.js`):** Unchanged same-tab exams use `allowImplicitSnapshot: !!activeSnapshot` when `snapshot_id` and explicit answer content are omitted; explicit wrong `snapshot_id` or exam drift still rejects. When `snapshot_id` + option identity match, unparseable copied LaTeX warns in `bestEffort` mode without blocking; only matching a *different* choice triggers `ID_CONFLICT`. `similarityScore` fallback runs only when `snapshotValid === false` and comparison returned `unsupported`/`incomplete`—never override `'different'` or guess across differing numbers/signs. In `matchBankAnswers`, multiple cached entries sharing an ID deduplicate only if all candidates pass `math.validateExam` and produce the exact same `resolvedAnswerSignature`.
3. **Prose-Safe Extraction (`core/content-extract.js`):** Preserve `splitPlain()` prose guards (`a/an`, `and/or`, `his/her`, `well-known`, valid dates `18/12/2021`, `$100` stay `text`), lossless `math_content` v1 segments, and exclusion of `.ans-span*`/form controls from question source fingerprints.
4. **DOM, Counting, History & `SHORT` Safety (`adapters/`):**
   - Navigate/count questions strictly via `.answer-sheet .option` and `app-sidebar-school-test .option` (never `[class*="sidebar"]`; live `<body>` carries `sidebar-fixed`).
   - `apiQuestionCount` counts `dataStandard` and nested `dataMaterial.datas`/`data` entries, not raw array length (which includes headings/material items).
   - `SHORT` inputs require Chromium native `execCommand('insertText')` + fallback events + `findCompletionButton` (`wasEditedWhileDone` blocks clicking `Bỏ qua` with a stale `done` marker).
   - `domUtils.createDebugLogger().writeStorage()` must tolerate sync/callback-less `chrome.storage.local.set` test mocks.
   - `OL_GET_HISTORY_ANSWERS` attaches partial verified `answers` on incomplete runs while keeping `ok: false`; `adapters/history.js` scrolls/waits for unhydrated cards (`waitForHistoryQuestion`) as well as `"Đang tải"` placeholders.
5. **CLI Pipeline, Concurrency, Config & Vault (`cli/`):**
   - Precedence is `CLI flags > config.json > defaults` (`loadRunnerConfig`/`resolveRunnerOptions`, `concurrency` / `prescanConcurrency` clamped `1..8`; see `config.example.json`).
   - `cli/submission-targets.js` resolves the shared CLI and dashboard settings. An omitted target inherits the saved value. A `null` target disables it for the run. Use the whole-exam clock for submission timing. Bind API question weights to the current question identity before estimating a score.
   - Dry-run previews targets and fills the original answer key. For `--submit`, validate the modified selections in Strict mode and keep the original key in the cache. Use `estimatedScore` for the preview and `score` for the value reported by Onluyen.
   - `effectiveBatchConcurrency` sets the `createWorkGate` limit for active browser work across accounts on one shared browser, reusing pre-scan sessions (`sameUrlPath`), serializing per-`testId` solving via `solveCoordinator` and interactive prompts via `stdinCoordinator`; waiting for a submission window releases the work slot so idle accounts never block other accounts. `prepareExam` briefly awaits `__ONLUYEN_CACHED_QUESTIONS__` and retries `OL_PREPARE_EXAM` once on `PAGE_CHANGED` races without relaxing `content.js` `reconcileSourceContext`.
   - `enterTest` ignores `.breadcrumb` links and awaits Angular hydration; `submitTest` handles countdown `.btn-submit` buttons, pending-grading screens (`"Nộp bài thành công"` / `"Bài làm đang được chấm điểm"`), and retries the confirmation check when a full-page navigation destroys the execution context; `readPostSubmitResult` handles both `Điểm số X` and `X Điểm` and skips `extractHistoryAnswersFromPage` when `gradingPending` or `historyComplete === true`.
   - `cli/account-vault.js` encrypts credentials at rest with AES-256-GCM (AAD `onluyen-kit-vault-v1`) wrapped via Windows DPAPI (`CurrentUser`), `scrypt` (`ONLUYEN_VAULT_PASSWORD`), or `keyfile`.
6. **Local Dashboard (`cli/dashboard/` + `dashboard/`):** Bind `127.0.0.1` only; token→`HttpOnly; SameSite=Strict` cookie exchange; Origin/`Sec-Fetch-Site` rejection; CSP `default-src 'self'` means no inline `<style>`/`style=`/handlers and no external URLs in `dashboard/`. The runner is always spawned as a child with existing flags (never `require`d), piped stdin, one run at a time (`RUN_ACTIVE` 409); `submit:true` requires `confirm:"NOP"` server-side too; every line/payload leaving the server passes `redact.js`. `PUT /api/links` replaces `bulk-tests.txt` (comments preserved, invalid/duplicate lines dropped and reported). `POST /api/cache/clear` requires `confirm:"XOA"` and must never delete `vault/`, `logs/`, `config.json` or `bulk-tests.txt`. `dashboard/` is outside `pack-crx.js`'s whitelist, so it never ships in the `.crx`.
7. **Boundaries:** Keep `examRevision`/`activeExamKey` and `assertLiveQuestion(i)` guards intact. Keep zero forbidden domain references (`tests/smoke.test.js`). Never commit `config.json`, `.env`, `vault/`, `*.vault.json`, `dist/`, personal `bulk-tests.txt` URLs, real test IDs/emails/passwords/API keys, `cache/`, `logs/`, `*.zip`, or leave `tmp-*` / `tests/tmp-*` scratch files.
