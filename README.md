# DEXS — Performance Suite

Ứng dụng tối ưu Windows 11 chạy native: shell **WinForms + WebView2**, lõi **Node.js** cục bộ, giao diện tiếng Việt. Mọi thao tác ghi đều cần quyền quản trị, mở hộp xác nhận kèm giải thích "làm gì · mất gì · máy nào bị đổi", và có đường hoàn tác.

Phiên bản hiện tại: **1.1.0**

## Tính năng

| Nhóm | Việc làm |
| --- | --- |
| Tổng quan | Điểm sức khỏe máy, RAM/CPU/ổ đĩa, hành động nhanh |
| Tiến trình | Liệt kê process, nhóm theo ứng dụng, chỉ kill mục an toàn |
| Chẩn đoán | 10–16 mục kiểm tra: RAM, ổ đĩa, startup, dịch vụ, game, mạng |
| Khởi động | Bật/tắt mục startup, có sao lưu trạng thái gốc |
| Riot Mode | Pre-flight Vanguard, GPU preference, fullscreen optimization, overlay, power plan |
| Tinh chỉnh | 23 tweak có giải thích, tự sao lưu registry/dịch vụ, hoàn tác từng mục hoặc tất cả |
| Tối ưu mạng | Ping gateway/internet, DNS, Wi-Fi, TCP autotuning, Nagle; sửa từng lỗi có đường lui |
| Tối ưu Chrome | RAM theo loại process, extension nền, cache; chỉ xoá cache khi Chrome đã đóng |
| Dấu vết | Tìm app theo tên, dò file/registry/dịch vụ/task, dọn vào vùng cách ly có `restore.ps1` |
| Cập nhật | Đọc manifest, hiện changelog, tải gói, xác minh SHA-256 trước khi cài |

DEXS **không bao giờ** kill Riot/Vanguard (`vgc`, `vgk`, `vgtray`, `RiotClientServices`, `VALORANT`) — kể cả khi chọn "kill tất cả".

## Yêu cầu

- Windows 10/11 x64
- WebView2 Runtime (Windows 11 có sẵn; Windows 10 tải Evergreen Runtime từ Microsoft)
- Node.js 18+ **hoặc** đặt `node.exe` vào `runtime\`
- PowerShell 5.1
- Quyền admin cho các thao tác ghi (không có admin thì app chạy chế độ chỉ đọc)

## Chạy nhanh

```powershell
git clone https://github.com/mizuhoang422-coder/DEXS.git
cd DEXS
```

Đặt `node.exe` vào `runtime\` (khuyến nghị, để app tự chứa), hoặc cài Node.js từ nodejs.org.

```powershell
.\Start.bat
```

Lần đầu chạy sẽ hiện **một** hộp UAC. Từ chối vẫn dùng được ở chế độ chỉ đọc; bấm chip quyền ở đáy sidebar để xin lại.

## Cài shortcut

```powershell
powershell -ExecutionPolicy Bypass -File .\Install.ps1
```

Tạo shortcut Desktop + Start Menu, ghi `data\installed.json`. Dùng `-Root` nếu chạy bản copy ở thư mục khác.

## Build shell

`DEXS.exe` có sẵn trong `shell\`. Muốn build lại từ `shell\DEXS.cs`:

```powershell
powershell -ExecutionPolicy Bypass -File .\build-shell.ps1
```

Cần .NET Framework 4.x (`csc.exe` có sẵn trong Windows) và 3 DLL WebView2 đã kèm trong `shell\`.

## Cập nhật

- Manifest mặc định: `update.json` trong thư mục cài đặt.
- Muốn dùng feed riêng: host một file JSON cùng schema, dán URL vào dialog cập nhật. URL lưu tại `data\update-config.json`.
- Gói tải về được lưu ở `data\updates\`, kiểm tra SHA-256, rồi `Update.ps1` sao lưu code cũ vào `data\backup-<thời gian>` trước khi thay file.
- `data\` và `runtime\` không bị ghi đè khi cập nhật.

## Cấu trúc

```
DEXS/
├─ shell/
│  ├─ DEXS.cs                 # native shell: single instance, UAC, backend lifecycle
│  ├─ DEXS.exe                # bản build sẵn
│  └─ Microsoft.Web.WebView2.*.dll, WebView2Loader.dll
├─ public/                    # UI: index.html, app.js, styles.css, features-ui.js, features.css
├─ server.js                  # HTTP server cục bộ + API
├─ features.js                # tweaks, update, footprint, network, Chrome, Riot
├─ tweaks.js                  # danh mục 23 tweak
├─ assets/                    # logo, icon
├─ tools/make-icon.ps1
├─ Install.ps1 / Update.ps1 / Stop.ps1 / launch.ps1
├─ Start.bat / Stop.bat
└─ update.json
```

`data\`, `runtime\`, `dist\` không nằm trong repo.

## An toàn và hoàn tác

- Tweak: chụp giá trị registry/dịch vụ gốc trước khi ghi; hoàn tác từng mục hoặc toàn bộ.
- Dọn dấu vết: **move** thư mục vào `data\quarantine\<thời gian>-<tên>`, kèm `manifest.json` và `restore.ps1`; dịch vụ/task chỉ disable, không xoá.
- Chrome: từ chối xoá cache nếu còn process `chrome.exe`; không tự kill process.
- Mạng: mỗi fix ghi rõ đổi gì, mất gì; DNS cũ được lưu để trả về DHCP.
- API cục bộ yêu cầu token phiên (`data\runtime.json`) và kiểm tra admin cho mọi POST ghi.

## Giới hạn đã biết

- Chi tiết Wi-Fi (SSID/sóng/kênh) cần admin **và** Location đang bật; thiếu thì DEXS hiện ghi chú thay vì số rỗng.
- Chưa có feed cập nhật công khai; `update.json` đang để trống `url`.
- Một số tweak và thay đổi mạng chỉ có hiệu lực đầy đủ sau khi khởi động lại Windows.
- Bản 1.1.0 chưa test end-to-end bước "áp dụng cập nhật" trên bản cài thật (mới test tải + xác minh SHA-256).

## Giấy phép

Repo chưa gắn giấy phép. Liên hệ tác giả trước khi dùng lại mã nguồn hoặc phát hành bản sửa đổi.
