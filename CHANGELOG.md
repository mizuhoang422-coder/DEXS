# Changelog

## 1.1.0 — 2026-12-12

### Thêm

- Tab **Tinh chỉnh**: 23 tweak có giải thích, tự sao lưu registry/dịch vụ, hoàn tác từng mục hoặc tất cả.
- Trình **cập nhật**: đọc manifest, hiện changelog, tải gói, xác minh SHA-256 trước khi cài.
- Tab **Dấu vết ứng dụng**: tìm file, registry, service, scheduled task, process; dọn vào vùng cách ly kèm `restore.ps1`.
- Tab **Tối ưu mạng**: đo ping gateway/internet, DNS, Wi-Fi, TCP autotuning; sửa từng lỗi có đường lui.
- Tab **Tối ưu Chrome**: đọc process/renderer/GPU, extension nền, cache; chỉ xoá cache khi Chrome đã đóng.
- **Riot Mode**: pre-flight Vanguard, GPU preference, fullscreen optimization, overlay, power plan.

### Sửa

- Deep link `#tweaks/#network/#chrome/#footprint` không còn bị boot của `app.js` ghi đè.
- `[hidden]` luôn thắng display của component (nút cập nhật, nút back của rail).
- Sidebar 12 mục không còn che chip quyền và số phiên bản.
- Chế độ rail icon: nhãn nhóm chuyển thành đường phân cách, không bị ép dọc; mọi tab có tooltip.

## 1.0.0 — 2026-12-11

- Bản đầu: tổng quan, tiến trình, chẩn đoán, khởi động, Riot Mode, quét lại, dọn tạm, nhật ký.
- Shell WinForms + WebView2, backend Node.js cục bộ, shortcut Desktop.
