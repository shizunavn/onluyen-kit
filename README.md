# 🦉 OnluyenKit

> Chrome/Edge MV3 Extension & Node.js CLI hỗ trợ đọc đề thi trên `app.onluyen.vn` (bảo toàn LaTeX/MathML & hình ảnh), tạo prompt AI, giải qua Gemini API và tự động điền đáp án an toàn.

![Manifest V3](https://img.shields.io/badge/Chrome%20%2F%20Edge-Manifest%20V3-2f80ed?style=flat-square)
![Node.js](https://img.shields.io/badge/Node.js-22.12%2B-16a34a?style=flat-square)
![Zero Build](https://img.shields.io/badge/Runtime-Zero--Build%20JS-a855f7?style=flat-square)

[Tính năng](#-tính-năng) • [Cài đặt](#-cài-đặt-extension) • [Orion iOS](#-orion-browser-ios--ipados) • [Sử dụng](#-hướng-dẫn-sử-dụng) • [CLI](#-cli-tùy-chọn) • [Kiến trúc & Test](#-kiến-trúc--kiểm-thử) • [Bảo mật](#-dữ-liệu--quyền-truy-cập) • [Báo lỗi](#-báo-lỗi)

---

## ✨ Tính năng

- **Đọc đề nguyên bản:** Thu thập cả câu hỏi, hình ảnh và công thức Toán/Lý (LaTeX/MathML) mà không làm biến dạng văn bản Tiếng Anh hay câu hỏi nhiều phần tư liệu.
- **Hỗ trợ đầy đủ các dạng bài Onluyen:** Trắc nghiệm (`MCQ`), Đúng/Sai (`TF`), Trả lời ngắn (`SHORT` trên MathPlay), bài thi toàn trang (`/school/test/docx/…`) và Tự luyện (`/practices/…`).
- **2 luồng giải AI linh hoạt:** Gọi trực tiếp **Gemini API** (`gemini-4-neon` / `gemini-4-hydrogen`) với key pool cá nhân, hoặc **Sao chép Prompt AI** kèm ảnh để dùng với ChatGPT, Claude, Gemini Web.
- **Chống đảo đáp án:** Khớp bằng `snapshot_id`, ID câu/ID lựa chọn và nội dung cấu trúc; có thể trích xuất đáp án chuẩn trực tiếp từ trang Kết quả/History đã chấm.
- **An toàn mặc định (Best-Effort):** Tự động cô lập câu lỗi/thiếu đáp án để điền trọn các câu hợp lệ còn lại và báo rõ danh sách câu cần tự kiểm tra. Extension **không bao giờ tự bấm Nộp bài**.

---

## 📦 Cài đặt Extension

Extension chạy trực tiếp không cần cài Node.js hay bước build:

1. Clone repo hoặc tải **Code → Download ZIP** rồi giải nén.
2. Mở `chrome://extensions` (hoặc `edge://extensions`) và bật **Developer mode**.
3. Chọn **Load unpacked**, trỏ tới thư mục gốc chứa [`manifest.json`](manifest.json).
4. Mở bài kiểm tra/luyện tập trên `app.onluyen.vn`, tải lại trang (`F5`) và mở biểu tượng **OnluyenKit**.

> Khi kéo bản cập nhật mới từ repo, bấm **Reload** extension rồi `F5` lại trang Onluyen.

---

## 📱 Orion Browser (iOS / iPadOS)

Orion trên iOS 17+ chạy được extension Chrome/Firefox ở mức beta. OnluyenKit hỗ trợ **sideload thủ công** (chưa có trên App Store):

1. Trên máy tính, chạy `npm run pack`: script [`pack-crx.js`](pack-crx.js) đóng gói extension thành `dist/onluyen-kit-<version>.crx` (CRX3, đã ký) và `dist/onluyen-kit-<version>.zip` — chỉ chứa file thật sự cần cho extension (`manifest.json`, `popup.*`, `core/`, `adapters/`…), không kèm `node_modules/`, `logs/`, `cache/`.
2. Chuyển file `.crx` (hoặc `.zip`) sang iPhone/iPad (AirDrop, iCloud Drive, Files…), cài **Orion ≥ 1.5.7** từ App Store, mở **Settings → Extensions**, bấm dấu `+` và chọn file vừa chuyển. Orion nhận cả file `.crx` (install "file-based extension").
3. **Mở sẵn tab `app.onluyen.vn` trước** khi bật extension (Orion 1.5.7 không tự tiêm content script vào tab đã mở sẵn), hoặc bật extension rồi tải lại tab.
4. Lần đầu bấm biểu tượng OnluyenKit, Orion hỏi quyền truy cập từng site → chọn **Allow** cho `app.onluyen.vn`.

**Đã hỗ trợ cho màn hình cảm ứng:** popup full-width với nút cao ≥ 44pt; tự tiêm lại content script khi mất kết nối (Orion không gửi được message tới tab đang mở); tiêm `inject.js` qua `chrome.scripting` khi CSP chặn `<script src>` (lỗi Orion 1.5.7); sao chép clipboard qua `execCommand` dự phòng khi WebKit mất user activation; tải file qua Blob khi `chrome.downloads` không chạy; lưu tiến trình bot vào `chrome.storage.local` và hiện banner **Tiếp tục** trong popup sau khi iOS thu hồi bộ nhớ / Orion bị đẩy xuống background.

> Khoá ký nằm ở `dist/crx-key.pem`: tạo một lần rồi dùng lại, nên Extension ID giữ nguyên qua các bản cập nhật — đừng xoá hay commit file này (`dist/` đã nằm trong `.gitignore`). Muốn đổi Extension ID thì xoá khoá rồi chạy lại `npm run pack`.

**Giới hạn đã biết trên iOS:** chưa được kiểm chứng thực địa (SHORT input, clipboard, download, bot chạy dài khi app bị suspend); CLI Puppeteer và `npm test` chỉ chạy trên desktop, không chạy trong Orion iOS. Nếu iOS thu hồi extension giữa phiên, mở lại popup và bấm **Tiếp tục** để chạy tiếp từ câu đang dở.

---

## 🚀 Hướng dẫn sử dụng

| Luồng sử dụng | Cách thao tác trong Popup |
| :--- | :--- |
| **1. Prompt cho AI ngoài** | Bấm **Copy Prompt** (chép thẳng vào clipboard) hoặc **Tải file** (lưu file `.txt` kèm ảnh vào `Downloads`) → gửi AI → dán JSON vào ô nhập → bấm **Nạp Database** → **Bắt đầu Tự Điền**. |
| **2. AI Tự Giải 1-Click** | Thêm API key vào tab **API Key (Gemini)** (Paid chạy `gemini-4-neon` → `gemini-4-hydrogen`; Free chạy `gemini-4-hydrogen` → `gemini-3.8-flash`) → quay lại tab chính bấm **AI Tự Giải Trực Tiếp**. |
| **3. Lấy đáp án từ History** | Mở trang Kết quả bài đã làm → bấm **Lấy & Sao chép đáp án** để lưu đáp án kèm ID & nội dung gốc, dùng lại khi làm lại đề bị xáo trộn. |

**Công cụ chẩn đoán & học tập đi kèm:**
- **Kiểm tra toàn bộ đề / Xuất báo cáo lỗi:** Đối chiếu JSON với đề trực tiếp trên trang mà không chọn đáp án, tải về báo cáo JSON nếu có sai lệch.
- **Debug:** Tải nhật ký từng câu của lần chạy bot gần nhất (không chứa nội dung đề hay đáp án).
- **Tab Ghi Chú & Feedback:** Tạo prompt gia sư Socratic (**Prompt Gợi ý**), xuất đề sang Markdown/JSON và lưu ghi chú cục bộ.

<details>
<summary>📄 Xem định dạng JSON đáp án chuẩn</summary>

Ưu tiên định dạng object bọc gọn kèm `snapshot_id` (lấy tự động trong prompt), hoặc mảng `[...]` trực tiếp:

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

</details>

---

## 🖥️ CLI (tùy chọn)

Dùng để chạy hàng loạt bài kiểm tra qua Puppeteer (**Node.js 22.12+** + Chrome/Edge).

> **Cách nhanh nhất (không cần nhớ cờ CLI):** nhấp đúp [`start.bat`](start.bat) trên Windows hoặc chạy `npm start` (`node cli/menu.js`) để mở menu tiếng Việt điều khiển toàn bộ luồng (làm bài, quét History, quản lý tài khoản mã hóa, chỉnh `config.json`, sửa `bulk-tests.txt`).

```sh
npm ci

# Chế độ chạy thử (không bấm Nộp bài cuối cùng)
npm run bulk:dry

# Hoặc truyền tham số chi tiết
node cli/bulk-runner.js --links bulk-tests.txt --answers answers.json --dry-run --headed
```

| Tham số | Mặc định | Mô tả |
| :--- | :--- | :--- |
| `--links <file>` | `bulk-tests.txt` | Danh sách URL bài thi (mỗi dòng 1 link, `#` để bỏ qua). |
| `--url <url>` | — | Chạy trực tiếp một hoặc nhiều URL `app.onluyen.vn` (phân cách bằng dấu phẩy hoặc lặp cờ). |
| `--account <alias>` / `--all-accounts` | — | Chạy tài khoản chỉ định hoặc toàn bộ tài khoản đang bật trong kho mã hóa. |
| `--vault <file>` | `vault/accounts.enc.json` | Đường dẫn file kho tài khoản đã mã hóa. |
| `--mode <api\|prompt\|ask>` | `ask` | Chế độ giải khi thiếu đáp án: `api` (Gemini API), `prompt` (xuất prompt cho AI ngoài rồi dán JSON), hoặc `ask` (hỏi lựa chọn). Có viết tắt `--api`, `--prompt`. |
| `--export-prompt-only` | Tắt | Xuất file prompt + copy clipboard rồi thoát sạch (không chờ dán JSON). |
| `--scan-only` / `--no-prescan` | Bật quét trước | Khi chạy nhiều tài khoản, mặc định quét chỉ-đọc song song để gom đáp án History từ acc đã làm sẵn; `--scan-only` chỉ quét kiểm tra trạng thái. |
| `--concurrency <N>` (`-j`) | `2` (hoặc `config.json`) | Số tài khoản chạy song song (tối đa `8`) dùng chung 1 trình duyệt, tái sử dụng session sau khi quét và chia sẻ cache đáp án. |
| `--config <file>` | `config.json` | File JSON cấu hình `headless` (`true`/`false`), `concurrency`, `prescanConcurrency`, `prescan`, `mode`, `apiTimeoutSec`. Xem [`config.example.json`](config.example.json). |
| `--api-timeout <sec>` | `90` | Timeout mỗi request Gemini API (giây). |
| `--answers <files>` | — | File JSON đáp án có sẵn (nhiều file cách nhau bằng dấu phẩy). |
| `--gemini-config <file>` | `config.json` | File JSON cấu hình `geminiApiKeys` / `paidApiKeys` (hoặc dùng env `GEMINI_API_KEY` / `GEMINI_API_KEYS`). |
| `--dry-run` / `--submit` | `--dry-run` | `--submit` bật chế độ kiểm tra **Strict** toàn đề trước khi nộp bài cuối. |
| `--auto` / `--no-paste` | Tắt | Không dừng hỏi dán JSON thủ công, tự dùng cache/History/Gemini. |
| `--force` | Tắt | Bỏ qua cache bỏ qua local của tài khoản để kiểm tra lại bài trực tiếp. |
| `--headed` / `--headless` | `--headed` | Hiện hoặc ẩn cửa sổ trình duyệt khi chạy. |

**Quản lý nhiều tài khoản (mã hóa AES-256-GCM + Windows DPAPI):**

```sh
node cli/accounts.js add                      # Thêm 1 tài khoản (che mật khẩu khi nhập)
node cli/accounts.js import --stdin           # Nhập nhanh nhiều tài khoản (Account name / Password hoặc user|pass)
node cli/accounts.js list                     # Liệt kê danh sách (ẩn mật khẩu)
node cli/accounts.js verify --all --headless  # Kiểm tra đăng nhập đồng loạt
npm run bulk:all:dry                          # Chạy thử tất cả tài khoản theo bulk-tests.txt
```

<details>
<summary>⚙️ Mẫu config.json tối thiểu cho Gemini CLI</summary>

```json
{
  "geminiApiKeys": ["YOUR_API_KEY"]
}
```

</details>

---

## 📊 Bảng điều khiển web (dashboard)

Dashboard cục bộ để điều khiển runner bằng chuột: tổng quan trạng thái, chạy/dừng lượt chạy với thanh tiến trình theo từng tài khoản, quản lý tài khoản, sửa `bulk-tests.txt` có kiểm tra link, xem kết quả & xuất CSV/JSON, chỉnh thiết lập.

```sh
npm run dashboard          # hoặc: start.bat dashboard, hoặc chọn [6] trong menu
```

- Chỉ lắng nghe `127.0.0.1`, mở bằng URL kèm token một lần (cookie `HttpOnly` + `SameSite=Strict`), CSP `default-src 'self'`, không framework, không thêm npm dependency.
- Chạy thử (dry-run) là mặc định; **nộp bài thật phải gõ `NOP` để xác nhận** — dashboard không bao giờ tự nộp.
- Khoá Gemini chỉ hiển thị số lượng; mật khẩu không bao giờ rời khỏi máy (thêm/xoá qua `publicAccountView`).
- `dashboard/` không được đóng gói vào `.crx` (`pack-crx.js` dùng whitelist). Đặc tả API: [`dashboard/API.md`](dashboard/API.md). Kiểm thử: `node tests/dashboard.test.js`.

## 🧪 Kiến trúc & Kiểm thử

```sh
npm test   # Chạy toàn bộ 9 suites (unit + Puppeteer DOM/popup/CLI/DOCX)
node tests/dashboard.test.js   # Suite dashboard (không cần Chrome)
```

| Thành phần | Vai trò chính |
| :--- | :--- |
| [`core/`](core/) | Tiện ích DOM (`dom-utils`), trích xuất đề (`content-extract`), đối chiếu công thức 4 tầng (`matcher`), tạo prompt (`prompt-builder`), Gemini client (`gemini-client`). |
| [`adapters/`](adapters/) | Bộ điều hợp theo từng giao diện: `step-school`, `mathplay`, `docx`, `practice`, `history`, `registry`. |
| [`content.js`](content.js), [`inject.js`](inject.js) | Hook API đề thi trong page context và điều phối quy trình thu thập/tự điền. |
| [`background.js`](background.js), [`popup.html`](popup.html), [`popup.js`](popup.js) | Service worker MV3 và giao diện điều khiển extension. |
| [`cli/bulk-runner.js`](cli/bulk-runner.js) | Runner Puppeteer dùng chung driver với extension. |
| [`cli/dashboard/`](cli/dashboard/), [`dashboard/`](dashboard/) | Máy chủ cục bộ + giao diện web điều khiển runner (spawns `bulk-runner`, không `require`). |

Chi tiết đặc tả đối chiếu công thức và quy ước phát triển xem tại [`MATH_CONTENT.md`](MATH_CONTENT.md) và [`AGENTS.md`](AGENTS.md).

---

## 🔒 Dữ liệu & Quyền truy cập

- API key, database đáp án và ghi chú được lưu cục bộ trong `chrome.storage.local`.
- Dữ liệu đề/ảnh chỉ được gửi tới `generativelanguage.googleapis.com` khi bạn kích hoạt tính năng Gemini; không có telemetry hay máy chủ trung gian.
- `config.json`, `.env`, `vault/`, `cache/`, `logs/` và file tạm `tmp-*` được loại trừ trong [`.gitignore`](.gitignore). Không commit URL bài cá nhân trong `bulk-tests.txt`.

---

## 🐛 Báo lỗi

Mở **Feedback / Báo lỗi** trong extension để sao chép mẫu thông tin (đính kèm file từ **Xuất báo cáo lỗi** hoặc **Debug** đã che thông tin cá nhân) và gửi qua:

- [GitHub Issues](https://github.com/shizunavn/onluyen-kit/issues)
- Discord: `lam017367`
- [Facebook](https://www.facebook.com/profile.php?id=61591530574387)
