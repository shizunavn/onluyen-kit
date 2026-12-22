#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
cmd=${1:-menu}
if (( $# )); then shift; fi
case "$cmd" in
  help|-h|--help)
    echo 'bash start.sh [setup|doctor|menu|dashboard|accounts|scan|auto|bulk|scores|upd] [options]'
    echo 'auto [--account NAME] [--submit]    Mặc định chạy thử với mọi tài khoản đang bật.'
    exit ;;
  upd|setup|doctor|menu|dashboard|accounts|scan|auto|bulk|scores) ;;
  *) echo "Lệnh không hợp lệ: $cmd (xem bash start.sh help)" >&2; exit 2 ;;
esac

termux=false
if [[ ${PREFIX:-} == */com.termux/files/usr ]]; then
  termux=true
  export PUPPETEER_SKIP_DOWNLOAD=true
  case "$(pwd -P)/" in
    /sdcard/*|/storage/*) echo 'Clone vào thư mục HOME của Termux để npm tạo được symlink.' >&2; exit 1 ;;
  esac
  need=()
  command -v curl >/dev/null || need+=(curl)
  command -v jq >/dev/null || need+=(jq)
  command -v sha256sum >/dev/null || need+=(coreutils)
  if [[ $cmd != upd ]]; then
    command -v node >/dev/null || need+=(nodejs-lts)
    command -v npm >/dev/null || need+=(npm)
    command -v termux-open-url >/dev/null || need+=(termux-tools)
  fi
  if (( ${#need[@]} )); then pkg install -y "${need[@]}"; fi
fi
if [[ $cmd == upd ]]; then exec bash upd "$@"; fi

node_ok() {
  node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22 || (a===22 && b>=12) ? 0 : 1)' 2>/dev/null
}
if $termux; then
  if ! node_ok; then
    runtime=nodejs-lts
    if dpkg-query -W -f='${Status}' nodejs 2>/dev/null | grep -q 'install ok installed'; then runtime=nodejs; fi
    pkg install -y "$runtime" npm
  fi
  if [[ ! -x ${CHROME_PATH:-} && ! -x ${PUPPETEER_EXECUTABLE_PATH:-} &&
        ! -x "$PREFIX/bin/chromium-browser" && ! -x "$PREFIX/bin/chromium" ]]; then
    pkg install -y x11-repo
    pkg install -y chromium
  fi
fi
if ! node_ok || ! command -v npm >/dev/null; then
  echo 'Cần Node.js >= 22.12 và npm.' >&2; exit 1
fi

# Check the installed tree even if the lockfile is unchanged (interrupted install).
if [[ $cmd == setup || package-lock.json -nt node_modules/.package-lock.json ]] ||
   ! node -e 'require("puppeteer"); const fs = require("node:fs");
     for (const [dir,pkg] of Object.entries(require("./package-lock.json").packages)) {
       if (dir && !pkg.optional && !pkg.dev && (!fs.existsSync(dir+"/package.json") ||
         JSON.parse(fs.readFileSync(dir+"/package.json")).version !== pkg.version)) process.exit(1);
     }' 2>/dev/null; then
  npm ci --no-audit --no-fund
fi
if $termux && [[ $cmd != setup && $cmd != doctor ]]; then
  stamp=node_modules/.onluyen-browser-ok
  chrome=$(node -p 'require("./cli/browser").detectChrome().path || ""')
  if [[ ! -f $stamp || -z $chrome || $chrome -nt $stamp || cli/browser.js -nt $stamp ]] ||
     [[ $(cat "$stamp") != "$chrome" ]]; then
    node cli/doctor.js
    printf '%s\n' "$chrome" > "$stamp"
  fi
fi
case "$cmd" in
  setup|doctor) exec node cli/doctor.js ;;
  menu) exec node cli/menu.js "$@" ;;
  dashboard) exec node cli/dashboard/index.js --open "$@" ;;
  accounts) exec node cli/accounts.js "$@" ;;
  scores) exec node cli/score-refresh.js "$@" ;;
  bulk) exec node cli/bulk-runner.js "$@" ;;
  scan|auto)
    opts=(--headless --dry-run)
    if [[ $cmd == scan ]]; then opts+=(--scan-only); else opts+=(--auto --mode api); fi
    all=true
    for ((i=1;i<=$#;i++)); do
      case "${!i}" in
        --account)
          next=$((i+1))
          if [[ -z ${!next:-} || ${!next} == -* ]]; then echo 'Thiếu tên sau --account' >&2; exit 2; fi
          all=false ;;
        --account=*) echo 'Dùng --account TEN' >&2; exit 2 ;;
        --submit) if [[ $cmd == scan ]]; then echo 'scan chỉ đọc' >&2; exit 2; fi ;;
      esac
    done
    if $all; then opts+=(--all-accounts); fi
    exec node cli/bulk-runner.js "${opts[@]}" "$@" ;;
esac
