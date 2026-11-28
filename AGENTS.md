# AGENTS.md

Coding agent instructions for `OnluyenStudyHelper` (`OnluyenKit`). For feature/schema details, see `README.md` and `MATH_CONTENT.md`.

## Runtime & Layout Rules

- **Zero-Build Runtime:** Chrome MV3 extension + Node.js (`22.12+`) Puppeteer CLI for `https://app.onluyen.vn/*`. No bundler or transpiler; never use ESM `import`/`export` or npm runtime dependencies in extension files (`core/`, `adapters/`, `math-content.js`, `content.js`, `inject.js`, `background.js`, `popup.js`).
- **UMD & Strict Load Order:** Modules in `core/` and `adapters/` attach to `globalThis.OnluyenKit` in browsers and export CommonJS in Node. `manifest.json` (`content_scripts[0].js`) defines the strict runtime order (`core/*` -> `math-content.js` -> `adapters/*` -> `content.js`), which `cli/bulk-runner.js` and `tests/helpers/load-driver.js` load dynamically. Any added/renamed/removed runtime script must update `manifest.json` in dependency order.
- **UI & Worker:** Keep all `$('id')` selectors in `popup.js` synced with `popup.html` (`tests/smoke.test.js` checks this).

## Commands & Scoped Verification

Run from repo root (Chrome/Edge or `CHROME_PATH` required for Puppeteer suites). On Windows PowerShell 5.1, chain commands with `;`, not `&&`.

- **While iterating (targeted):**
  - `core/matcher.js`, `core/content-extract.js`, `core/prompt-builder.js`: `node tests/math-content.test.js; node tests/source-prompt.test.js; node tests/resilience.test.js`
  - `adapters/*`, `content.js`, `popup.*`: `node tests/smoke.test.js; node tests/question-dom.test.js; node tests/preflight.test.js; node tests/docx.test.js`
  - `cli/bulk-runner.js`: `node tests/cli.test.js`
- **Before finishing runtime/cross-cutting changes (`core/`, `adapters/`, `content.js`, `manifest.json`):** `npm test` (runs all 8 suites).
- **CLI dry-run:** `npm run bulk:dry` (only `--submit` submits tests).

## Non-Obvious Invariants

1. **Extension = Best-Effort; CLI `--submit` = Strict:** `validateDatabase`/`runAutoBot` defaults to `mode: 'bestEffort'` (skips/isolates bad questions, reports them in `BOT_DONE`, never clicks final Submit). `cli/bulk-runner.js` passes `strict: true` before `--submit`. In `runAutoBot`, `answerEntryForCurrentQuestion(qNumber)` must not fall back to `currentQuestionSourceId()` unless `currentQuestionMatches(qNumber)` holds.
2. **Identity-First Matching (`core/matcher.js`):** Unchanged same-tab exams use `allowImplicitSnapshot: !!activeSnapshot` when `snapshot_id` and explicit answer content are omitted; explicit wrong `snapshot_id` or exam drift still rejects. When `snapshot_id` + option identity match, unparseable copied LaTeX warns in `bestEffort` mode without blocking; only matching a *different* choice triggers `ID_CONFLICT`. `similarityScore` fallback runs only when `snapshotValid === false` and comparison returned `unsupported`/`incomplete`—never override `'different'` or guess across differing numbers/signs.
3. **Prose-Safe Extraction (`core/content-extract.js`):** Preserve `splitPlain()` prose guards (`a/an`, `and/or`, `his/her`, `well-known`, valid dates `18/12/2021`, `$100` stay `text`), lossless `math_content` v1 segments, and exclusion of `.ans-span*`/form controls from question source fingerprints.
4. **DOM, Counting & `SHORT` Safety (`adapters/`):**
   - Navigate/count questions strictly via `.answer-sheet .option` and `app-sidebar-school-test .option` (never `[class*="sidebar"]`; live `<body>` carries `sidebar-fixed`).
   - `apiQuestionCount` counts `dataStandard` and nested `dataMaterial.datas`/`data` entries, not raw array length (which includes headings/material items).
   - `SHORT` inputs require Chromium native `execCommand('insertText')` + fallback events + `findCompletionButton` (`wasEditedWhileDone` blocks clicking `Bỏ qua` with a stale `done` marker).
   - `domUtils.createDebugLogger().writeStorage()` must tolerate sync/callback-less `chrome.storage.local.set` test mocks.
5. **Boundaries:** Keep `examRevision`/`activeExamKey` and `assertLiveQuestion(i)` guards intact. Keep zero forbidden domain references (`tests/smoke.test.js`). Never commit `config.json`, `.env`, personal `bulk-tests.txt` URLs, `cache/`, `logs/`, `*.zip`, or leave `tmp-*` / `tests/tmp-*` scratch files.
