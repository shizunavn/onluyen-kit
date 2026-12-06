/**
 * Screen registry.
 *
 * Paths are repo-root-relative (`dashboard/...`) so the contract's existence
 * checker can resolve them from the repository root. The static server serves
 * `dashboard/` as its root, so app.js strips the leading `dashboard/` before
 * resolving the module import and stylesheet link against the document base.
 */
export const screens = [
  {
    id: 'overview',
    title: 'Tổng quan',
    icon: '◧',
    module: 'dashboard/assets/js/screens/overview.js',
    css: 'dashboard/assets/css/screens/overview.css',
  },
  {
    id: 'runs',
    title: 'Lượt chạy',
    icon: '▤',
    module: 'dashboard/assets/js/screens/runs.js',
    css: 'dashboard/assets/css/screens/runs.css',
  },
  {
    id: 'accounts',
    title: 'Tài khoản',
    icon: '◉',
    module: 'dashboard/assets/js/screens/accounts.js',
    css: 'dashboard/assets/css/screens/accounts.css',
  },
  {
    id: 'tests',
    title: 'Bộ đề',
    icon: '▦',
    module: 'dashboard/assets/js/screens/tests.js',
    css: 'dashboard/assets/css/screens/tests.css',
  },
  {
    id: 'results',
    title: 'Kết quả',
    icon: '▥',
    module: 'dashboard/assets/js/screens/results.js',
    css: 'dashboard/assets/css/screens/results.css',
  },
  {
    id: 'settings',
    title: 'Cài đặt',
    icon: '⚙',
    module: 'dashboard/assets/js/screens/settings.js',
    css: 'dashboard/assets/css/screens/settings.css',
  },
];
