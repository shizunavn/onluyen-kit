# OnluyenKit

Extension Chrome/Edge (Manifest V3) và bộ công cụ Node.js CLI cho `app.onluyen.vn`. Dự án trích xuất đề thi kèm hình ảnh và công thức Toán/Lý (LaTeX/MathML), giải bằng Gemini API hoặc AI bên ngoài, rồi tự điền đáp án vào trang làm bài. Extension không bao giờ tự bấm nộp bài.

Hỗ trợ trắc nghiệm (`MCQ`), đúng/sai (`TF`), trả lời ngắn (`SHORT` trên giao diện MathPlay), bài thi toàn trang (`/school/test/docx/...`) và tự luyện (`/practices/...`). Khi điền bài, extension đối chiếu theo mã câu hỏi, mã lựa chọn và nội dung đã chuẩn hóa để không bị lệch nếu đề đảo thứ tự; câu nào lỗi hoặc thiếu đáp án sẽ được bỏ qua và liệt kê lại để bạn tự kiểm tra.

## Cài đặt

### Chrome / Edge

Extension chạy trực tiếp bằng JavaScript thuần, không cần cài Node.js hay build.

1. Clone repo hoặc tải file ZIP rồi giải nén.
2. Mở `chrome://extensions` (hoặc `edge://extensions`) và bật Developer mode.
3. Chọn Load unpacked, trỏ vào thư mục gốc chứa [`manifest.json`](manifest.json).
4. Mở bài kiểm tra hoặc luyện tập trên `app.onluyen.vn`, tải lại trang (`F5`), rồi mở popup OnluyenKit.

Khi kéo code mới về, bấm Reload trên trang quản lý extension và `F5` lại tab Onluyen.

### Orion trên iOS / iPadOS (thử nghiệm)

Orion trên iOS 17+ (`>= 1.5.7`) cho phép cài extension từ file cục bộ:

1. Chạy `npm run pack` trên máy tính. Script [pack-crx.js](https://www.google.com/search?q=pack-crx.js) đóng gói các file cần thiết vào `dist/onluyen-kit-<version>.crx` (CRX3 đã ký) và `dist/onluyen-kit-<version>.zip`.
2. Chuyển file `.crx` hoặc `.zip` sang iPhone/iPad, mở Settings -> Extensions trong Orion, bấm `+` và chọn file.
3. Mở sẵn tab `app.onluyen.vn` (hoặc tải lại tab sau khi bật extension). Ở lần mở popup đầu tiên, chọn Allow cho `app.onluyen.vn`.

Khóa ký được tạo một lần tại `dist/crx-key.pem` để giữ nguyên Extension ID qua các bản cập nhật (`dist/` đã nằm trong `.gitignore`, không commit file này). Xóa khóa rồi chạy lại `npm run pack` nếu muốn tạo ID mới.

Bản chạy trên Orion iOS chưa được kiểm thử thực tế đầy đủ cho các trường hợp nhập liệu `SHORT`, clipboard, tải file hoặc khi iOS tạm dừng tiến trình nền. Nếu phiên bị ngắt giữa chừng, mở lại popup và bấm Tiếp tục để chạy từ câu đang dở. CLI Puppeteer và `npm test` chỉ chạy trên desktop.

## Cách dùng Extension

Mở popup OnluyenKit khi đang ở trang làm bài hoặc trang kết quả trên `app.onluyen.vn`.

### Giải bằng AI ngoài (ChatGPT, Claude, Gemini Web)

Bấm Copy Prompt (chép thẳng vào clipboard) hoặc Tải file (lưu file `.txt` kèm ảnh). Gửi nội dung đó cho AI, dán mảng hoặc object JSON trả về vào ô nhập trong popup, bấm Nạp Database rồi bấm Bắt đầu Tự Điền.

### Giải trực tiếp qua Gemini API

Thêm API key trong tab API Key (Gemini), quay lại tab chính và bấm AI Tự Giải Trực Tiếp. Key trả phí ưu tiên `gemini-4-neon` (dự phòng `gemini-4-hydrogen`); key miễn phí dùng `gemini-4-hydrogen` (dự phòng `gemini-3.8-flash`).

### Lấy đáp án từ trang kết quả (History)

Mở trang kết quả của một bài đã chấm và bấm Lấy & Sao chép đáp án. Extension sẽ lưu đáp án kèm ID câu và nội dung gốc để bạn dùng lại khi làm lại đề bị xáo trộn.

### Công cụ kiểm tra và học tập trong popup

Popup có thêm ba mục phụ: Kiểm tra toàn bộ đề / Xuất báo cáo lỗi (so khớp JSON với đề trên trang mà không chọn đáp án), Debug (tải log từng câu của lần chạy gần nhất, không ghi nội dung đề hay đáp án), và tab Ghi chú & Feedback (tạo Prompt Gợi ý kiểu Socratic, xuất đề ra Markdown/JSON và lưu ghi chú cục bộ).

&lt;details&gt;
&lt;summary&gt;Định dạng JSON đáp án&lt;/summary&gt;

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

&lt;/details&gt;

## Chạy hàng loạt (CLI & Dashboard)

Phần tùy chọn dành cho desktop khi cần chạy nhiều bài hoặc nhiều tài khoản bằng Puppeteer. Yêu cầu Node.js `22.12+` và Chrome hoặc Edge cài sẵn.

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

Server chỉ lắng nghe trên `127.0.0.1`, xác thực bằng token một lần qua cookie (`HttpOnly`, `SameSite=Strict`) và bật CSP `default-src 'self'`. Chế độ mặc định là `dry-run`; muốn nộp bài thật phải gõ `NOP` để xác nhận. Giao diện chỉ hiện số lượng Gemini API key và không xuất mật khẩu tài khoản ra ngoài. Đặc tả endpoint xem tại [dashboard/API.md](https://www.google.com/search?q=dashboard/API.md).

### Quản lý nhiều tài khoản

Danh sách tài khoản được mã hóa bằng AES-256-GCM (kết hợp Windows DPAPI):

```sh
node cli/accounts.js add                      # Thêm 1 tài khoản (ẩn mật khẩu khi nhập)
node cli/accounts.js import --stdin           # Nhập nhiều tài khoản (user|pass)
node cli/accounts.js list                     # Liệt kê tài khoản
node cli/accounts.js verify --all --headless  # Kiểm tra đăng nhập đồng loạt
npm run bulk:all:dry                          # Chạy thử toàn bộ tài khoản theo bulk-tests.txt
```

&lt;details&gt;
&lt;summary&gt;Tham số CLI và mẫu config.json&lt;/summary&gt;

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
| `--concurrency <N>` (`-j`) | `2` (hoặc `config.json`) | Số tài khoản chạy song song (tối đa `8`), dùng chung trình duyệt và cache đáp án. |
| `--config <file>` | `config.json` | File cấu hình `headless`, `concurrency`, `prescanConcurrency`, `prescan`, `mode`, `apiTimeoutSec`. Xem [config.example.json](https://www.google.com/search?q=config.example.json). |
| `--api-timeout <sec>` | `90` | Timeout (giây) cho mỗi request Gemini API. |
| `--answers <files>` | (trống) | File JSON đáp án có sẵn (nhiều file cách nhau bằng dấu phẩy). |
| `--gemini-config <file>` | `config.json` | File chứa `geminiApiKeys` / `paidApiKeys` (hoặc dùng env `GEMINI_API_KEY` / `GEMINI_API_KEYS`). |
| `--dry-run` / `--submit` | `--dry-run` | `--submit` bật kiểm tra Strict toàn đề trước khi nộp bài. |
| `--auto` / `--no-paste` | Tắt | Không dừng chờ dán JSON thủ công, tự dùng cache/History/Gemini. |
| `--force` | Tắt | Bỏ qua cache skip cục bộ của tài khoản để kiểm tra lại bài trực tiếp. |
| `--headed` / `--headless` | `--headed` | Hiện hoặc ẩn cửa sổ trình duyệt. |

Mẫu `config.json` tối thiểu cho Gemini CLI:

```json
{
  "geminiApiKeys": ["YOUR_API_KEY"]
}
```

&lt;/details&gt;

## Dữ liệu & Quyền riêng tư

- API key, database đáp án và ghi chú trong extension lưu cục bộ tại `chrome.storage.local`.
- Nội dung đề và hình ảnh chỉ gửi tới `generativelanguage.googleapis.com` khi bạn bật tính năng giải bằng Gemini; dự án không có telemetry hay server trung gian.
- `config.json`, `.env`, `vault/`, `cache/`, `logs/`, `dist/` và các file tạm `tmp-*` đã nằm trong [.gitignore](https://www.google.com/search?q=.gitignore). Không commit URL bài thi cá nhân trong `bulk-tests.txt`.

## Phát triển & Kiểm thử

| Đường dẫn | Vai trò |
| :--- | :--- |
| [core/](https://www.google.com/search?q=core/) | Tiện ích DOM (`dom-utils`), trích xuất đề (`content-extract`), đối chiếu công thức 4 tầng (`matcher`), tạo prompt (`prompt-builder`), Gemini client (`gemini-client`). |
| [adapters/](https://www.google.com/search?q=adapters/) | Adapter theo từng giao diện Onluyen: `step-school`, `mathplay`, `docx`, `practice`, `history`, `registry`. |
| [`content.js`](content.js), [`inject.js`](inject.js) | Hook API đề thi trong page context và điều phối quy trình đọc đề/tự điền. |
| [`background.js`](background.js), [`popup.html`](popup.html), [`popup.js`](popup.js) | Service worker Manifest V3 và giao diện popup. |
| [cli/bulk-runner.js](https://www.google.com/search?q=cli/bulk-runner.js) | Runner Puppeteer dùng chung lõi trích xuất và khớp đáp án với extension. |
| [cli/dashboard/](https://www.google.com/search?q=cli/dashboard/), [dashboard/](https://www.google.com/search?q=dashboard/) | HTTP server cục bộ và giao diện web điều khiển runner. |

```sh
npm test                       # Chạy toàn bộ 9 suites (unit + Puppeteer DOM/popup/CLI/DOCX/dashboard)
node tests/dashboard.test.js   # Chạy riêng suite dashboard (không cần Chrome)
```

Đặc tả đối chiếu công thức Toán và quy ước phát triển nằm tại [MATH\_CONTENT.md](https://www.google.com/search?q=MATH_CONTENT.md) và [`AGENTS.md`](AGENTS.md).

## Báo lỗi

Mở mục Feedback / Báo lỗi trong extension để sao chép mẫu báo cáo (đính kèm file từ Xuất báo cáo lỗi hoặc Debug đã ẩn thông tin cá nhân) và gửi qua:

- [GitHub Issues](https://www.google.com/search?q=https://github.com/shizunavn/onluyen-kit/issues)
- Discord: `lam017367`
- [Facebook](https://www.google.com/search?q=https://www.facebook.com/profile.php%3Fid%3D61591530574387)
