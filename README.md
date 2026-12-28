# OnluyenKit

Extension Chrome/Edge (Manifest V3) và bộ công cụ Node.js CLI cho `app.onluyen.vn`. Dự án trích xuất đề thi kèm hình ảnh, audio (câu nghe) và công thức Toán/Lý (LaTeX/MathML), giải bằng Gemini API hoặc AI bên ngoài, rồi tự điền đáp án vào trang làm bài. Extension không bao giờ tự bấm nộp bài.

Hỗ trợ trắc nghiệm (`MCQ`), đúng/sai (`TF`), trả lời ngắn (`SHORT` trên giao diện MathPlay), bài thi toàn trang (`/school/test/docx/...`) và tự luyện (`/practices/...`). Khi điền bài, extension đối chiếu theo mã câu hỏi, mã lựa chọn và nội dung đã chuẩn hóa để không bị lệch nếu đề đảo thứ tự; câu nào lỗi hoặc thiếu đáp án sẽ được bỏ qua và liệt kê lại để bạn tự kiểm tra.

## Cài đặt

### Chrome / Edge

Extension chạy trực tiếp bằng JavaScript thuần, không cần cài Node.js hay build.

1. Clone repo hoặc tải file ZIP rồi giải nén.
2. Mở `chrome://extensions` (hoặc `edge://extensions`) và bật Developer mode.
3. Chọn Load unpacked, trỏ vào thư mục gốc chứa `manifest.json`.
4. Mở bài kiểm tra hoặc luyện tập trên `app.onluyen.vn`, tải lại trang (`F5`), rồi mở popup OnluyenKit.

Khi kéo code mới về, bấm Reload trên trang quản lý extension và `F5` lại tab Onluyen.

Các bản đóng gói CRX và ZIP của extension có trên [GitHub Releases](https://github.com/shizunavn/onluyen-kit/releases). Để dùng CLI và dashboard, clone repo hoặc tải mã nguồn của bản phát hành.

### Android / Termux – CLI và dashboard

Chạy trong HOME của Termux, không cần root hoặc cài CRX. Lần đầu:

```bash
cd "$HOME"
pkg install -y git
git clone https://github.com/shizunavn/onluyen-kit.git
cd onluyen-kit
bash start.sh dashboard
```

Nếu đã clone, vào thư mục repo và chạy `git pull --ff-only`, sau đó `bash start.sh dashboard`. Trên Termux, launcher tự kiểm tra Node.js 22.12+, npm, công cụ tải file, Chromium từ x11-repo và các gói npm trong lockfile. Lần đầu có thể tải nhiều dữ liệu. Puppeteer dùng Chromium của Termux, không tải Chrome desktop. Nếu trình duyệt Android không tự mở dashboard, mở URL 127.0.0.1 in tại terminal và giữ phiên Termux đang chạy. Giữ kín URL chứa token.

1. Thêm tài khoản và đường dẫn bài trong dashboard. Cấu hình khóa Gemini nếu muốn giải tự động bằng API. Đề có thể được gửi tới Gemini. Cũng có thể dùng đáp án có sẵn hoặc chọn chế độ prompt từ menu.
2. Quét trước với `bash start.sh scan`. Dùng `bash start.sh auto --account TEN` để chạy thử một tài khoản. Nếu bỏ `--account TEN`, lệnh auto chọn mọi tài khoản đang bật. Chạy thử có thể mở đề và làm đồng hồ bắt đầu chạy.
3. Chỉ dùng `bash start.sh auto --account TEN --submit` khi muốn nộp thật. Runner có thể nộp cả khi còn câu trống. Xem kết quả và nhật ký trong dashboard.

| Lệnh | Công dụng |
| --- | --- |
| `bash start.sh` | Menu tương tác như start.bat |
| `bash start.sh accounts add` | Nhập tài khoản tại terminal |
| `bash start.sh accounts verify --all` | Kiểm tra đăng nhập |
| `bash start.sh auto -j 1 --prescan-concurrency 1` | Chạy thử tuần tự để giảm tải |
| `bash start.sh bulk --mode prompt --dry-run` | Chuyển tùy chọn trực tiếp cho runner |
| `bash start.sh scores` | Đọc lại điểm |
| `bash start.sh doctor` | Mở trang thử cục bộ và kiểm tra nhập liệu |
| `bash start.sh setup` | Cài lại gói npm và kiểm tra trình duyệt |
| `bash start.sh upd` | Tải CRX mới nhất. Cập nhật CLI bằng Git |

Không có DISPLAY thì Chromium tự chạy ẩn. Để hiện cửa sổ cần phiên X11 đang hoạt động và DISPLAY hợp lệ. Riêng Termux, Chromium chạy với `--no-sandbox`, chỉ dùng với nguồn tin cậy. Sao chép prompt vào clipboard cần ứng dụng Termux:API và gói termux-api tùy chọn. Prompt vẫn được lưu ra file khi không có clipboard. Android có thể dừng tiến trình nền. Kho tài khoản mặc định trên Android dùng keyfile trong thư mục riêng, không chép vault Windows dùng DPAPI sang Android.

### Tải bản mới trên Linux / Termux

Trong thư mục repo, chạy `bash upd`. Để cài lệnh dùng ở mọi thư mục trên Termux:

```sh
pkg install bash curl jq coreutils
termux-setup-storage
install -m 755 upd "$PREFIX/bin/upd"
upd
```

Trên Linux cần Bash, curl, jq và GNU coreutils. Dùng `install -Dm755 upd "$HOME/.local/bin/upd"` nếu thư mục này nằm trong PATH.

- `upd --check` xem bản ổn định mới nhất. `upd --zip` tải ZIP thay cho CRX.
- Mặc định lưu vào `~/storage/downloads` nếu có, nếu không dùng `~/Downloads`. Dùng `upd --dir "$HOME/Downloads"` để chọn thư mục.
- Lệnh kiểm tra SHA-256 từ GitHub Releases, bỏ qua file đã đúng và giữ các phiên bản cũ. Mở trình duyệt hỗ trợ extension để cài file vừa tải. Lệnh không sửa CLI, cấu hình hay tài khoản.

### Orion trên iOS / iPadOS (thử nghiệm)

Orion trên iOS 17+ (`>= 1.5.7`) cho phép cài extension từ file cục bộ:

1. Chạy `npm run pack` trên máy tính. Script `pack-crx.js` đóng gói các file cần thiết vào `dist/onluyen-kit-<version>.crx` (CRX3 đã ký) và `dist/onluyen-kit-<version>.zip`.
2. Chuyển file `.crx` hoặc `.zip` sang iPhone/iPad, mở Settings -> Extensions trong Orion, bấm `+` và chọn file.
3. Mở sẵn tab `app.onluyen.vn` (hoặc tải lại tab sau khi bật extension). Ở lần mở popup đầu tiên, chọn Allow cho `app.onluyen.vn`.

Khóa ký được tạo một lần tại `dist/crx-key.pem` để giữ nguyên Extension ID qua các bản cập nhật (`dist/` đã nằm trong `.gitignore`, không commit file này). Xóa khóa rồi chạy lại `npm run pack` nếu muốn tạo ID mới.

Bản chạy trên Orion iOS chưa được kiểm thử thực tế đầy đủ cho các trường hợp nhập liệu `SHORT`, clipboard, tải file hoặc khi iOS tạm dừng tiến trình nền. Nếu phiên bị ngắt giữa chừng, mở lại popup và bấm Tiếp tục để chạy từ câu đang dở. Trên Android, xem hướng dẫn Termux ở trên.

## Cách dùng Extension

Mở popup OnluyenKit khi đang ở trang làm bài hoặc trang kết quả trên `app.onluyen.vn`.

### Giải bằng AI ngoài (ChatGPT, Claude, Gemini Web)

Bấm Copy Prompt (chép thẳng vào clipboard) hoặc Tải file (lưu file `.txt` kèm ảnh/audio). Gửi nội dung đó cho AI, dán mảng hoặc object JSON trả về vào ô nhập trong popup, bấm Nạp Database rồi bấm Bắt đầu Tự Điền.

### Giải trực tiếp qua Gemini API

Thêm API key trong tab API Key (Gemini), quay lại tab chính và bấm AI Tự Giải Trực Tiếp. Key trả phí ưu tiên `gemini-4-neon` (dự phòng `gemini-4-hydrogen`); key miễn phí dùng `gemini-4-hydrogen` (dự phòng `gemini-3.8-flash`).

### Lấy đáp án từ trang kết quả (History)

Mở trang kết quả của một bài đã chấm và bấm Lấy & Sao chép đáp án. Extension sẽ lưu đáp án kèm ID câu và nội dung gốc để bạn dùng lại khi làm lại đề bị xáo trộn.

### Công cụ kiểm tra và học tập trong popup

Popup có thêm ba mục phụ: Kiểm tra toàn bộ đề / Xuất báo cáo lỗi (so khớp JSON với đề trên trang mà không chọn đáp án), Debug (tải log từng câu của lần chạy gần nhất, không ghi nội dung đề hay đáp án), và tab Ghi chú & Feedback (tạo Prompt Gợi ý kiểu Socratic, xuất đề ra Markdown/JSON và lưu ghi chú cục bộ).

### Bài thi `exam-school` trên `thi.onluyen.vn`

Extension chạy trên `https://thi.onluyen.vn/*` gồm ba content script: `thi-guard.js` (đặt `localStorage.debug_monitor='true'` từ `document_start`; có thể tắt trong cài đặt extension bằng `examSchool.settings.debugMonitor=false`), `adapters/exam-school.js` và `content-exam.js`. Mở form **Bài thi exam-school** trong popup để xem trạng thái, đề, điền đáp án và nộp bài; form không tự bấm Bắt đầu/Nộp khi chưa xác nhận.

- Điền đáp án: thử lại tối đa 3 pass cho câu lỗi/DOM chưa sẵn sàng rồi đọc lại DOM để xác minh radio đã được giữ lựa chọn.
- Nộp bài: bấm nút Nộp (bấm xác nhận modal nếu có) rồi poll `test/info` tới khi `status=2`, thử bấm lại mỗi 7 giây trong tối đa 60 giây. Kết quả hiển thị theo dữ liệu máy chủ (điểm, đúng/sai/bỏ). Modal, redirect hay done marker chỉ là gợi ý, không dùng để xác nhận đã nộp.
- Dọn dữ liệu ghi hình local (`session-recordings`, `edrec_active_session`, `cheating_logs_*`) bằng nút trong form; không xoá đáp án/bài làm.

### Định dạng JSON đáp án

Ưu tiên định dạng object có `snapshot_id` (lấy tự động trong prompt để khóa đúng phiên đề), hoặc mảng `[...]` trực tiếp:

```json
{
  "snapshot_id": "<token-tu-prompt>",
  "answers": [
    { "cau": 1, "id": "12905165", "loai": "MCQ", "dap_an": "B" },
    { "cau": 2, "id": "12905166", "loai": "TF", "dap_an": { "a": "Đúng", "b": "Sai", "c": "Đúng", "d": "Sai" } },
    { "cau": 3, "id": "12905167", "loai": "SHORT", "dap_an": "2027" }
  ]
}
```

## Chạy hàng loạt (CLI & Dashboard)

Phần tùy chọn khi cần chạy nhiều bài hoặc nhiều tài khoản bằng Puppeteer. Yêu cầu Node.js `22.12+` và Chrome hoặc Edge cài sẵn.

```sh
npm ci

# Mở menu tương tác tiếng Việt (trên Windows có thể nhấp đúp start.bat)
npm start

# Mở dashboard web cục bộ (hoặc chạy: start.bat dashboard)
npm run dashboard

# Chạy thử danh sách link trong bulk-tests.txt (mặc định không nộp bài)
npm run bulk:dry
```

### Dashboard web cục bộ

`npm run dashboard` mở giao diện trình duyệt để chạy hoặc dừng runner, theo dõi tiến trình từng tài khoản, sửa `bulk-tests.txt`, quản lý tài khoản và xuất kết quả ra CSV/JSON.

Server chỉ lắng nghe trên `127.0.0.1`, xác thực bằng token một lần qua cookie (`HttpOnly`, `SameSite=Strict`) và bật CSP `default-src 'self'`. Chế độ mặc định là `dry-run`; muốn nộp bài thật phải gõ `NOP` để xác nhận. Giao diện chỉ hiện số lượng Gemini API key và không xuất mật khẩu tài khoản ra ngoài. Đặc tả endpoint xem tại `dashboard/API.md`.

### Kiểm tra trạng thái bài thi `exam-school`

Trong menu `npm start`, dán link `https://thi.onluyen.vn/exam-school/...`, chọn một tài khoản trong vault rồi chọn **Chạy thử**. Có thể kiểm tra trực tiếp từ terminal bằng lệnh sau.

```sh
node cli/thi-exam.js "URL_BAI_THI" --account "TEN_TAI_KHOAN" --dry-run
```

Trên Windows, `start.bat thi` nhận cùng các đối số. Chế độ này đọc thông tin bài thi và trạng thái nộp qua phiên đăng nhập. Nếu dán link trang đang làm bài, CLI dùng trang giới thiệu để tra cứu trạng thái. Kết quả phân biệt số câu đã lưu với trạng thái đã nộp do máy chủ xác nhận.

### Quản lý nhiều tài khoản

Danh sách tài khoản được mã hóa bằng AES-256-GCM (DPAPI trên Windows, keyfile mặc định trên Termux):

```sh
node cli/accounts.js add                      # Thêm 1 tài khoản (ẩn mật khẩu khi nhập)
node cli/accounts.js import --stdin           # Nhập nhiều tài khoản (user|pass)
node cli/accounts.js list                     # Liệt kê tài khoản
node cli/accounts.js verify --all --headless  # Kiểm tra đăng nhập đồng loạt
npm run bulk:all:dry                          # Chạy thử toàn bộ tài khoản theo bulk-tests.txt
```

### Tham số CLI và mẫu config.json

Ví dụ gọi trực tiếp runner:

```sh
node cli/bulk-runner.js --links bulk-tests.txt --answers answers.json --dry-run --headed
```

| Tham số | Mặc định | Mô tả |
| :--- | :--- | :--- |
| `--links <file>` | `bulk-tests.txt` | Danh sách URL bài thi (mỗi dòng 1 link, dòng bắt đầu bằng `#` bị bỏ qua). |
| `--url <url>` | (trống) | Chạy trực tiếp một hoặc nhiều URL `app.onluyen.vn` (phân cách dấu phẩy hoặc lặp cờ). |
| `--account <alias>` / `--all-accounts` | (trống) | Chạy một tài khoản chỉ định hoặc toàn bộ tài khoản đang bật trong kho mã hóa. |
| `--vault <file>` | `vault/accounts.enc.json` | Đường dẫn file kho tài khoản mã hóa. |
| `--mode <api\|prompt\|ask>` | `ask` | Chế độ giải khi thiếu đáp án: `api`, `prompt`, hoặc `ask` (có viết tắt `--api`, `--prompt`). |
| `--export-prompt-only` | Tắt | Xuất file prompt và sao chép clipboard rồi thoát, không chờ dán JSON. |
| `--scan-only` / `--no-prescan` | Bật quét trước | Quét song song để gom đáp án History từ tài khoản đã làm sẵn; `--scan-only` chỉ kiểm tra trạng thái. |
| `--concurrency <N>` (`-j`) | `2` (hoặc `config.json`) | Số slot xử lý đồng thời (tối đa `8`), dùng chung trình duyệt và cache đáp án. Tài khoản đang chờ đến mốc nộp bài nhả slot để tài khoản khác vào làm ngay. |
| `--config <file>` | `config.json` | File cấu hình runner, gồm `submissionTargets` để lưu mặc định cho mốc nộp và mục tiêu điểm. Xem `config.example.json`. |
| `--api-timeout <sec>` | `90` | Timeout (giây) cho mỗi request Gemini API. |
| `--answers <files>` | (trống) | File JSON đáp án có sẵn (nhiều file cách nhau bằng dấu phẩy). |
| `--gemini-config <file>` | `config.json` | File chứa `geminiApiKeys` / `paidApiKeys` (hoặc dùng env `GEMINI_API_KEY` / `GEMINI_API_KEYS`). |
| `--dry-run` / `--submit` | `--dry-run` | `--submit` kiểm tra Strict từng đáp án (định danh khớp) rồi mới điền/nộp; một câu lỗi chỉ bị bỏ trống bắt buộc và ghi lý do, không chặn cả bài. `--dry-run` không bao giờ bấm nộp. |
| `--submit-after-min <phút>` / `--submit-jitter-min <phút>` | Tắt / `2` khi bật | Chọn mốc nộp từ phút mục tiêu đến phút mục tiêu cộng biên độ, có điều chỉnh theo giới hạn của đề. |
| `--target-score <điểm>` / `--score-jitter <điểm>` | Tắt / `0.5` khi bật | Chọn điểm dự kiến trong khoảng mục tiêu ± biên độ trên thang 0–10. Biên độ 0 dùng một mốc điểm. |
| `--no-submit-target` / `--no-score-target` |  | Tắt mục tương ứng cho lượt chạy hiện tại. |
| `--difficulty-mode <auto\|decisions\|offline>` | `auto` | Nguồn độ khó khi bật `--target-score`: `auto` dùng cache → JSON đã có → Gemini Decisions cho phần thiếu; `decisions` ưu tiên chấm lại bằng Decisions; `offline` không gửi dữ liệu ra ngoài. |
| `--no-difficulty-api` | Tắt | Tắt riêng việc gửi dữ liệu chấm độ khó (tương đương `--difficulty-mode offline`). |
| `--auto` / `--no-paste` | Tắt | Không dừng chờ dán JSON thủ công, tự dùng cache/History/Gemini. |
| `--force` | Tắt | Bỏ qua cache skip cục bộ của tài khoản để kiểm tra lại bài trực tiếp. |
| `--headed` / `--headless` | `--headed` | Hiện hoặc ẩn cửa sổ trình duyệt. |

Ví dụ xem trước mốc nộp 15–17 phút và điểm dự kiến 7,5–8,5:

```sh
node cli/bulk-runner.js --submit-after-min 15 --submit-jitter-min 2 --target-score 8 --score-jitter 0.5 --dry-run
```

Menu CLI và mục **Thiết lập** trên dashboard lưu mặc định vào `submissionTargets` trong `config.json`. Có thể chỉnh ở từng lượt trong menu hoặc màn **Lượt chạy**. Runner đọc thời lượng ở trang chi tiết hoặc trong API danh sách bài, rồi dùng đồng hồ làm bài và hạn nộp đọc được để giới hạn mốc chờ. Khi chưa xác định được đồng hồ của đề, runner hiển thị cảnh báo.

Một planner DP hợp nhất xử lý mọi loại đề: trắc nghiệm dùng điểm tối đa từng câu từ API (đề không có trọng số nào thì chia đều), Đúng/Sai 4 ý dùng thang 0%, 10%, 25%, 50%, 100% như trong [bài mẫu Onluyen](https://flexilearn.onluyen.vn/scorm/scormfiles/6e7437e665255ac5d823ac6a/index.html), trả lời ngắn dùng đáp án thay thế sai đã kiểm chứng số học hoặc bỏ trống đã xác minh trên trang, còn tự luận giữ nguyên và chỉ mở rộng khoảng điểm dự kiến (`estimatedScoreMin`–`estimatedScoreMax`). Khi có độ khó (cache `cache/difficulty/`, trường `do_kho` trong JSON AI, hoặc Gemini Decisions `gemini-decision-2`), câu khó được ưu tiên chịu phần điểm giảm; thiếu độ khó thì dùng trọng số trung bình/trung tính kèm cảnh báo, không heuristic. Đề thiếu trọng số hoặc planner không lập được kế hoạch/khả thi không đạt khoảng mục tiêu sẽ dùng điểm khả thi gần nhất nếu tính được; nếu không, runner ghi cảnh báo và dùng payload gốc đã xác minh kèm các câu buộc bỏ trống. Dry-run vẫn điền bộ đáp án gốc và hiển thị điểm dự kiến.

Nguyên tắc xử lý lỗi: **kiểm tra nghiêm ngặt theo từng đáp án, linh hoạt theo toàn bài**. Mỗi câu kết thúc đúng một trạng thái: `ANSWERED` (trang đã ghi nhận đủ), `BLANK_PLANNED` (bỏ trống theo kế hoạch điểm), `BLANK_FORCED` (lỗi nhưng đã xác nhận còn trống), `PARTIALLY_FILLED` (có dữ liệu chưa đủ, ví dụ Đúng/Sai mới 3/4 ý), `FAILED` (không xác minh được trạng thái cuối), `NOT_REACHED` (chưa tới khi dừng). Log/dashboard hiện kèm số câu đã trả lời, trống, điền dở, chưa xác minh, chưa tới và lý do từng câu lỗi. Khi bật `--submit`, bài được nộp nếu có ít nhất một câu đã ghi nhận (`answered > 0`) — kể cả nộp một phần — trừ khi bạn bấm dừng, đề thay đổi, hết hạn thực hoặc phiên không còn hợp lệ. Mốc dừng là mốc sớm nhất trong mốc nộp đã chọn và hạn thực trừ 15 giây xác nhận, kể cả khi tắt lịch nộp (hạn lấy từ đồng hồ trên trang/thời lượng đề/hạn giao bài). Cache đáp án chỉ lưu đáp án gốc đã xác minh và merge theo định danh câu theo phiên bản đề, không bị entry trống/điền dở/đã chỉnh điểm ghi đè. Tài khoản chỉ được đánh dấu hoàn thành sau khi trang xác nhận đã nộp (kể cả đang chờ chấm).

Sau khi nộp, runner chờ tối đa 10 giây để đọc điểm thật từ API History của Onluyen. Dashboard tự làm mới khi lượt chạy xong và cột **Điểm** hiển thị điểm trung bình thực tế (bài chấm muộn vẫn hiện `Chờ chấm`). Nếu Onluyen chấm chậm hơn, dashboard tự chạy `cli/score-refresh.js` vài lần; có thể bấm **Cập nhật điểm** ở màn Kết quả hoặc chạy tay:

```sh
node cli/score-refresh.js [--log <tên file>] [--headless|--headed]
```

Mẫu `config.json` tối thiểu cho Gemini CLI:

```json
{
  "geminiApiKeys": ["YOUR_API_KEY"]
}
```

## Dữ liệu & Quyền riêng tư

- API key, database đáp án và ghi chú trong extension lưu cục bộ tại `chrome.storage.local`.
- Nội dung đề và hình ảnh chỉ gửi tới `generativelanguage.googleapis.com` khi bạn bật tính năng giải bằng Gemini; dự án không có telemetry hay server trung gian.
- `config.json`, `.env`, `vault/`, `cache/`, `logs/`, `dist/` và các file tạm `tmp-*` đã nằm trong `.gitignore`. Không commit URL bài thi cá nhân trong `bulk-tests.txt`.

## Phát triển & Kiểm thử

| Đường dẫn | Vai trò |
| :--- | :--- |
| `core/` | Tiện ích DOM (`dom-utils`), trích xuất đề (`content-extract`), đối chiếu công thức 4 tầng (`matcher`), tạo prompt (`prompt-builder`), Gemini client (`gemini-client`). |
| `adapters/` | Adapter theo từng giao diện Onluyen: `step-school`, `mathplay`, `docx`, `practice`, `history`, `registry`. |
| `content.js`, `inject.js` | Hook API đề thi trong page context và điều phối quy trình đọc đề/tự điền. |
| `background.js`, `popup.html`, `popup.js` | Service worker Manifest V3 và giao diện popup. |
| `cli/bulk-runner.js` | Runner Puppeteer dùng chung lõi trích xuất và khớp đáp án với extension. |
| `cli/dashboard/`, `dashboard/` | HTTP server cục bộ và giao diện web điều khiển runner. |

```sh
npm test                       # Chạy toàn bộ 9 suites (unit + Puppeteer DOM/popup/CLI/DOCX/dashboard)
node tests/dashboard.test.js   # Chạy riêng suite dashboard (không cần Chrome)
```

Đặc tả đối chiếu công thức Toán và quy ước phát triển nằm tại `MATH_CONTENT.md` và `AGENTS.md`.

## Báo lỗi

Mở mục Feedback / Báo lỗi trong extension để sao chép mẫu báo cáo (đính kèm file từ Xuất báo cáo lỗi hoặc Debug đã ẩn thông tin cá nhân) và gửi qua:

- GitHub Issues: https://www.google.com/search?q=https://github.com/shizunavn/onluyen-kit/issues
- Discord: `lam017367`
- Facebook: https://www.google.com/search?q=https://www.facebook.com/profile.php%3Fid%3D61591530574387
