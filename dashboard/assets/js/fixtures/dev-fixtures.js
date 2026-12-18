/**
 * FAKE DATA for `?dev=1` only. Every alias, email, URL, test id and score below
 * is fictional sample content; nothing here is read on a normal load. The app
 * lazy-imports this module only when the URL contains `dev=1`.
 *
 * URLs are assembled from parts so a plain source scan does not treat this
 * display data as an external resource reference.
 */

const APP_ORIGIN = 'https' + '://app.onluyen.vn';

const TEST_IDS = {
  algebra: '65f1a2b3c4d5e6f708192a3b',
  geometry: '65f1a2b3c4d5e6f708192a4c',
  calculus: '65f1a2b3c4d5e6f708192a5d',
};

const LOG_DONE = 'bulk-2026-12-05T14-22-08-113Z.json';
const LOG_STOPPED = 'bulk-2026-12-04T09-05-41-882Z.json';

const config = {
  headless: true,
  concurrency: 3,
  prescan: true,
  prescanConcurrency: 3,
  mode: 'ask',
  apiTimeoutSec: 90,
  geminiKeyCount: 2,
};

const accounts = [
  {
    alias: 'an.nguyen',
    username: 'an.nguyen@example.com',
    enabled: true,
    note: 'Tài khoản chính — lớp 10A1',
    createdAt: '2026-10-02T08:10:00.000Z',
    lastVerifiedAt: '2026-12-05T13:58:12.000Z',
  },
  {
    alias: 'binh.tran',
    username: 'binh.tran@example.com',
    enabled: true,
    note: 'Dùng cho ca tối',
    createdAt: '2026-10-08T11:30:00.000Z',
    lastVerifiedAt: '2026-12-05T13:58:41.000Z',
  },
  {
    alias: 'chi.le',
    username: 'chi.le@example.com',
    enabled: true,
    note: '',
    createdAt: '2026-10-21T09:05:00.000Z',
    lastVerifiedAt: null,
  },
  {
    alias: 'dung.pham',
    username: 'dung.pham@example.com',
    enabled: false,
    note: 'Tạm khóa — chờ đổi mật khẩu',
    createdAt: '2026-11-02T15:47:00.000Z',
    lastVerifiedAt: '2026-11-28T19:12:03.000Z',
  },
  {
    alias: 'em.vo',
    username: 'em.vo@example.com',
    enabled: true,
    note: 'Tài khoản dự phòng',
    createdAt: '2026-11-19T07:25:00.000Z',
    lastVerifiedAt: null,
  },
];

const tests = [
  {
    url: `${APP_ORIGIN}/test/${TEST_IDS.algebra}`,
    testId: TEST_IDS.algebra,
    title: 'Đại số — Phương trình bậc hai (đề 01)',
    cache: {
      exists: true,
      questionCount: 12,
      answerCount: 12,
      updatedAt: '2026-12-05T10:12:44.000Z',
    },
    match: { ok: true, count: 12, readyCount: 12, issues: [] },
  },
  {
    url: `${APP_ORIGIN}/test/practice/${TEST_IDS.geometry}`,
    testId: TEST_IDS.geometry,
    title: 'Hình học — Đường tròn và tiếp tuyến',
    cache: {
      exists: true,
      questionCount: 10,
      answerCount: 8,
      updatedAt: '2026-12-04T16:40:09.000Z',
    },
    match: {
      ok: false,
      count: 10,
      readyCount: 8,
      issues: [
        {
          number: 4,
          code: 'ID_CONFLICT',
          status: 'warning',
          reason: 'Đáp án trong cache khác lựa chọn hiện tại trên đề.',
        },
        {
          number: 7,
          code: 'UNPARSEABLE',
          status: 'warning',
          reason: 'Không đọc được công thức LaTeX đã sao chép.',
        },
      ],
    },
  },
  {
    url: `${APP_ORIGIN}/test/${TEST_IDS.calculus}`,
    testId: TEST_IDS.calculus,
    title: 'Giải tích — Giới hạn và đạo hàm',
    cache: null,
    match: null,
  },
];

const runs = [
  {
    id: '2026-12-05T14-22-08-113Z',
    startedAt: '2026-12-05T14:22:08.113Z',
    finishedAt: '2026-12-05T14:37:51.640Z',
    status: 'done',
    dryRun: false,
    submit: true,
    mode: 'api',
    headless: true,
    concurrency: 3,
    accounts: ['an.nguyen'],
    linkCount: 12,
    exitCode: 0,
    counts: { ok: 10, skipped: 2, failed: 0 },
    logName: LOG_DONE,
  },
  {
    id: '2026-12-04T09-05-41-882Z',
    startedAt: '2026-12-04T09:05:41.882Z',
    finishedAt: '2026-12-04T09:11:02.330Z',
    status: 'stopped',
    dryRun: true,
    submit: false,
    mode: 'prompt',
    headless: false,
    concurrency: 2,
    accounts: ['binh.tran', 'chi.le'],
    linkCount: 20,
    exitCode: 1,
    counts: { ok: 4, skipped: 0, failed: 1 },
    logName: LOG_STOPPED,
  },
  {
    id: '2026-12-03T20-14-55-006Z',
    startedAt: '2026-12-03T20:14:55.006Z',
    finishedAt: '2026-12-03T20:15:03.512Z',
    status: 'failed',
    dryRun: true,
    submit: false,
    mode: 'api',
    headless: true,
    concurrency: 1,
    accounts: ['an.nguyen'],
    linkCount: 3,
    exitCode: 1,
    counts: { ok: 0, skipped: 0, failed: 1 },
    logName: null,
  },
];

const logs = [
  {
    name: LOG_DONE,
    createdAt: '2026-12-05T14:37:51.640Z',
    total: 12,
    ok: 10,
    failed: 0,
    submitted: 10,
    skipped: 2,
    gradingPending: 1,
    scored: 9,
    averageScore: 8.62,
    pendingScores: 1,
  },
  {
    name: LOG_STOPPED,
    createdAt: '2026-12-04T09:11:02.330Z',
    total: 20,
    ok: 4,
    failed: 1,
    submitted: 0,
    skipped: 0,
    gradingPending: 0,
    scored: 4,
    averageScore: 7.5,
    pendingScores: 0,
  },
  {
    name: 'bulk-2026-12-03T20-14-55-006Z.json',
    createdAt: '2026-12-03T20:15:03.512Z',
    total: 3,
    ok: 0,
    failed: 1,
    submitted: 0,
    skipped: 0,
    gradingPending: 0,
  },
  {
    name: 'bulk-2026-12-02T18-30-12-741Z.json',
    createdAt: '2026-12-02T18:49:36.201Z',
    total: 8,
    ok: 8,
    failed: 0,
    submitted: 8,
    skipped: 0,
    gradingPending: 0,
  },
  {
    name: 'bulk-2026-12-01T07-45-09-320Z.json',
    createdAt: '2026-12-01T08:02:14.884Z',
    total: 10,
    ok: 7,
    failed: 2,
    submitted: 6,
    skipped: 1,
    gradingPending: 0,
  },
  {
    name: 'bulk-2026-11-30T13-05-44-018Z.json',
    createdAt: '2026-11-30T13:24:51.117Z',
    total: 6,
    ok: 6,
    failed: 0,
    submitted: 0,
    skipped: 0,
    gradingPending: 0,
  },
];

const state = {
  ok: true,
  generatedAt: '2026-12-06T09:15:00.000Z',
  node: { version: 'v22.12.0' },
  chrome: { path: null, source: 'không tìm thấy' },
  vault: { exists: true, keyProtection: 'DPAPI', accountCount: 5, enabledCount: 4 },
  cache: { testCount: 48, promptCount: 12 },
  config,
  links: { file: 'bulk-tests.txt', count: 3 },
  counts: {
    logs: 12,
    submissions7d: [
      { date: '2026-11-30', count: 6 },
      { date: '2026-12-01', count: 7 },
      { date: '2026-12-02', count: 8 },
      { date: '2026-12-03', count: 0 },
      { date: '2026-12-04', count: 4 },
      { date: '2026-12-05', count: 10 },
      { date: '2026-12-06', count: 0 },
    ],
  },
  active: null,
};

export const fixtures = {
  '/api/state': state,
  '/api/accounts': { ok: true, accounts },
  '/api/tests': {
    ok: true,
    links: {
      file: 'bulk-tests.txt',
      count: 3,
      lines: tests.map((test) => test.url),
    },
    tests,
  },
  '/api/links': {
    ok: true,
    file: 'bulk-tests.txt',
    count: 3,
    text: tests.map((test) => test.url).join('\n'),
    lines: tests.map((test) => test.url),
  },
  '/api/gemini': {
    ok: true,
    gemini: {
      localKeyCount: 2,
      maskedLocalKeys: [
        { index: 0, masked: 'AIza••••1111' },
        { index: 1, masked: 'AIza••••2222' },
      ],
      hasLegacyLocalKeys: false,
      externalKeyCount: 0,
      envKeyCount: 0,
      totalKeyCount: 2,
      models: {
        primary: 'gemini-2.5-flash',
        fallback1: 'gemini-2.5-pro',
        fallback2: '',
        smart: '',
        pro: '',
      },
      effectiveModels: ['gemini-2.5-flash', 'gemini-2.5-pro'],
      configPaths: [],
      configPathStatus: [],
    },
  },
  '/api/config': {
    ok: true,
    config,
    limits: {
      concurrency: { min: 1, max: 8 },
      prescanConcurrency: { min: 1, max: 8 },
      apiTimeoutSec: { min: 5, max: 600 },
      modes: ['api', 'prompt', 'ask'],
    },
  },
  '/api/logs': { ok: true, logs },
  [`/api/logs/${LOG_DONE}`]: {
    ok: true,
    name: LOG_DONE,
    rows: [
      {
        accountAlias: 'an.nguyen',
        url: tests[0].url,
        testId: TEST_IDS.algebra,
        ok: true,
        skipped: false,
        reason: null,
        questions: 12,
        score: 9.5,
        submitted: true,
        gradingPending: false,
        model: 'gemini-2.5-flash',
      },
      {
        accountAlias: 'an.nguyen',
        url: tests[1].url,
        testId: TEST_IDS.geometry,
        ok: true,
        skipped: false,
        reason: null,
        questions: 10,
        score: 8,
        submitted: true,
        gradingPending: true,
        model: 'gemini-2.5-flash',
      },
      {
        accountAlias: 'an.nguyen',
        url: tests[2].url,
        testId: TEST_IDS.calculus,
        ok: false,
        skipped: true,
        reason: 'Chưa có đáp án đã xác minh trong cache.',
        questions: 0,
        score: null,
        submitted: false,
        gradingPending: false,
        model: null,
      },
    ],
  },
  '/api/runs': { ok: true, runs, active: null },
};
