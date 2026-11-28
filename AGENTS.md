# AGENTS.md

Instructions for coding agents working in `OnluyenStudyHelper` (`OnluyenKit`).

## Project Overview

- **Product:** Chrome/Edge Manifest V3 extension + Node.js (`22.12+`) Puppeteer bulk CLI for `https://app.onluyen.vn/*`.
- **Zero-Build Runtime:** There is **no bundler, transpiler, or build step**. Extension scripts run directly when loaded unpacked in `chrome://extensions`. Never introduce ES module `import`/`export` syntax or npm runtime dependencies into extension files (`core/`, `adapters/`, `math-content.js`, `content.js`, `inject.js`, `background.js`, `popup.js`).
- **Module Pattern:** Files under `core/` and `adapters/` use a universal UMD wrapper that attaches exports to `globalThis.OnluyenKit` in browsers and exports CommonJS modules (`module.exports`) in Node.js and tests.

## Architecture & Load Order

Runtime script order in `manifest.json` (`content_scripts[0].js`) is strict and shared dynamically by the CLI (`cli/bulk-runner.js`) and test harness (`tests/helpers/load-driver.js`):

1. `core/dom-utils.js` — DOM/visibility helpers, URL/storage keys (`examStorageKey`), `waitForCondition`, stabilized `waitForConditionQuiet`, and serialized `createDebugLogger`.
2. `core/content-extract.js` — Lossless HTML/MathJax/MathML/LaTeX extractor, API payload parser (`parseApiQuestions`, `apiQuestionCount`), and prose-safe `splitPlain()`.
3. `core/matcher.js` — Formula `canonicalize`, `compare`, `softCompare`, safe `similarityScore`, 4-tier `verifyChoice`, whole-exam `validateExam`, and sanitized `matchReport`.
4. `core/prompt-builder.js` — Compact prompt builder (`{"snapshot_id", "answers"}`), prompt chunking (`splitPrompt`), image manifest, and flexible JSON answer parsing (`parseJsonAnswerPayload`).
5. `core/gemini-client.js` — Unified Gemini `v1beta` client (`gemini-2.5-pro` / `gemini-2.5-flash` pools, cooldown tracking, image parts preparation).
6. `math-content.js` — Slim backward-compatible facade exporting `globalThis.OnluyenMath` / `module.exports`.
7. `adapters/mathplay.js` — MathPlay MCQ selection & Chromium native `insertText` `SHORT` input/save-state guards (`pendingShortInputs` / `wasEditedWhileDone`).
8. `adapters/step-school.js` — Standard `/school/test/step/` collector, completion verification (`findCompletionButton`), and per-question fill runner.
9. `adapters/docx.js` — Full-page `/school/test/docx/` multi-question adapter (ID-bound, autosave verification, no per-question submit).
10. `adapters/practice.js` — `/practices/` step progression adapter.
11. `adapters/history.js` — Graded `/school/test/history/` (`[id^="ans-student-"]`) answer extractor.
12. `adapters/registry.js` — Active route/DOM adapter selector (`docx` -> `practice` -> `stepSchool`).
13. `content.js` — Main content-script orchestrator, snapshot/context lifecycle, atomic database staging, Chrome message router, and Best-Effort execution loop.

Other entrypoints:
- `inject.js` — Injected into page context to hook `XMLHttpRequest`, `fetch`, and `JSON.parse` for live Onluyen API payloads (`ONLUYEN_RAW_TEST_DATA`).
- `background.js` — MV3 service worker handling tab badges, `OL_DOWNLOAD`, `OL_DOWNLOAD_IMAGE`, `OL_FETCH_IMAGE`, and Gemini API CORS fetches.
- `popup.html` / `popup.js` — Extension UI. All `$('id')` references in `popup.js` must exist in `popup.html` (checked by `tests/smoke.test.js`).
- `cli/bulk-runner.js` — Headless/headed Puppeteer runner sharing the exact driver scripts from `manifest.json` and `core/*`.

If you add, rename, or remove any script in `core/` or `adapters/`, update `manifest.json` (`content_scripts[0].js`) in exact dependency order.

## Commands & Verification

All commands run from the repo root (requires Chrome/Edge installed or `CHROME_PATH` set for Puppeteer suites). On Windows PowerShell 5.1, chain commands with `;` rather than `&&`.

```sh
# Full verification suite (all 8 suites: unit + Puppeteer DOM/popup/CLI/DOCX)
npm test

# Individual suites during targeted edits
node tests/smoke.test.js
node tests/math-content.test.js
node tests/resilience.test.js
node tests/question-dom.test.js
node tests/cli.test.js
node tests/preflight.test.js
node tests/source-prompt.test.js
node tests/docx.test.js

# CLI dry-run (never commits/submits final test without --submit)
npm run bulk:dry
```

Always run `npm test` cleanly after architectural or runtime edits before finishing. Do not wrap scratch scripts cleanly into the repository; `tmp-*` and `tests/tmp-*` are gitignored and should be removed if created during debugging.

## Critical Architectural Invariants

Read `MATH_CONTENT.md` and `README.md` before changing extraction, matching, or adapter logic. Never break these invariants:

1. **Extension = Best-Effort by Default; CLI `--submit` = Strict:**
   - Extension `validateDatabase` / `runAutoBot` defaults to `mode: 'bestEffort'`: valid questions fill even if other questions are missing/unmatched or fail at runtime, and skipped/failed question numbers are reported cleanly in `BOT_DONE`. The extension **never** clicks the final Submit (`Nộp bài`) button.
   - `cli/bulk-runner.js` passes `strict: true` when auto-running (`runAnswers`), preserving atomic all-or-nothing rejection before `--submit`.
   - When a question is skipped in `runAutoBot`, `answerEntryForCurrentQuestion(qNumber)` must not fall back to the *currently rendered* question's `sourceId` unless `currentQuestionMatches(qNumber)` holds.

2. **Identity-First + Soft Cross-Check (`core/matcher.js`):**
   - `validateExam` allows `allowImplicitSnapshot: !!activeSnapshot` when the user stays on the unchanged exam tab and the pasted JSON omits `snapshot_id` and explicit content evidence. Explicit mismatched `snapshot_id` values or exam changes must still fail validation.
   - When `snapshot_id` + choice identity (`idOption` / `label`) match cleanly, unparseable copied LaTeX in `noi_dung_dap_an` warns in `bestEffort` mode without blocking; only a genuine contradiction matching a different option triggers `ID_CONFLICT`.
   - `similarityScore` fallback runs **only** when `snapshotValid === false` and structured comparison returned `unsupported` or `incomplete`—never override a clean structural `'different'` result, and never guess across differing numbers or signs.

3. **Prose-Safe Extraction & Lossless Sources (`core/content-extract.js`):**
   - Do not break `splitPlain()` prose heuristics: English slash/hyphen pairs (`a/an`, `and/or`, `his/her`, `well-known`), valid calendar dates (`18/12/2021`), and currency (`$100`) must stay `text` with zero parser diagnostics.
   - Preserve original LaTeX/MathML inside `math_content` v1 segments. Exclude MathPlay response mirrors (`.ans-span*`) and form inputs from question source fingerprints.

4. **DOM, Navigation & `SHORT` Completion Safety (`adapters/`):**
   - Question navigation and counting must use **only** `.answer-sheet .option` and `app-sidebar-school-test .option`. Never match `[class*="sidebar"]` (live Onluyen `<body>` carries `sidebar-fixed`).
   - API question counting (`apiQuestionCount`) counts `dataStandard` and nested `dataMaterial.datas`/`dataMaterial.data` entries—never raw array length, which includes section headers/material blocks.
   - `SHORT` inputs require Chromium native editing (`document.execCommand('insertText')` with value-setter/event fallback) plus `findCompletionButton` verification: never click `Bỏ qua` on an unsaved field or reuse an old `done` marker after editing an already-saved short answer (`wasEditedWhileDone`).
   - `domUtils.createDebugLogger().writeStorage()` must remain resilient to test mocks whose `chrome.storage.local.set` returns neither a Promise nor invokes a callback.

5. **Context Guard & Safety Boundaries:**
   - Check `examRevision` / `activeExamKey` and `assertLiveQuestion(i)` before selecting or submitting answers to prevent cross-exam race conditions on SPA route changes.
   - Never add forbidden third-party domain names (`tests/smoke.test.js` fails if present).
   - Never commit secrets (`config.json`, `.env`, API keys), personal assignment URLs (`bulk-tests.txt`), `cache/`, `logs/`, or `*.zip` release archives.
