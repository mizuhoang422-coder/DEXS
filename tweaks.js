'use strict';
/*
 * DEXS tweak catalog — curated from the SoftDaisy pack and Windows behavior.
 * file: tweaks.js | every entry is reversible: server.js snapshots the previous
 * registry/service state before writing, and /api/tweaks/undo restores it.
 *
 * risk: safe    — reversible, no feature loss beyond its own toggle
 *       caution — measurable trade-off (perf vs feature, needs re-login/restart)
 *       risky   — removes a Windows/app feature the user may rely on
 *
 * ops: { kind:'reg', path, name, type:'DWord'|'String', value }
 *      { kind:'svc', name, start:'Disabled', stop:true }
 */

module.exports = [
  {
    id: 'game-mode',
    name: 'Bật Game Mode',
    group: 'Gaming',
    risk: 'safe',
    restart: false,
    summary: 'Windows dồn CPU/GPU cho game đang chạy foreground.',
    what: 'Bật AutoGameMode và AllowAutoGameMode trong HKCU. Windows giảm ưu tiên tác vụ nền khi game ở foreground.',
    impact: 'Không mất chức năng. Một số app stream/record có thể bị giảm ưu tiên khi đang chơi.',
    ops: [
      { kind: 'reg', path: 'HKCU:\\Software\\Microsoft\\GameBar', name: 'AutoGameModeEnabled', type: 'DWord', value: 1 },
      { kind: 'reg', path: 'HKCU:\\Software\\Microsoft\\GameBar', name: 'AllowAutoGameMode', type: 'DWord', value: 1 }
    ]
  },
  {
    id: 'game-dvr-off',
    name: 'Tắt Game DVR / Xbox capture',
    group: 'Gaming',
    risk: 'safe',
    restart: false,
    summary: 'Tắt ghi hình nền của Xbox Game Bar — nguồn stutter quen thuộc.',
    what: 'Đặt GameDVR_Enabled=0, AppCaptureEnabled=0 và policy AllowGameDVR=0. Windows không còn buffer video nền cho game.',
    impact: 'Mất tính năng record/clip bằng Xbox Game Bar. OBS, Medal, ShadowPlay vẫn hoạt động bình thường.',
    ops: [
      { kind: 'reg', path: 'HKCU:\\System\\GameConfigStore', name: 'GameDVR_Enabled', type: 'DWord', value: 0 },
      { kind: 'reg', path: 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\GameDVR', name: 'AppCaptureEnabled', type: 'DWord', value: 0 },
      { kind: 'reg', path: 'HKLM:\\SOFTWARE\\Policies\\Microsoft\\Windows\\GameDVR', name: 'AllowGameDVR', type: 'DWord', value: 0 }
    ]
  },
  {
    id: 'gpu-scheduling',
    name: 'Bật Hardware GPU Scheduling',
    group: 'Gaming',
    risk: 'caution',
    restart: true,
    summary: 'Đưa quản lý bộ nhớ GPU xuống driver — giảm latency khung hình.',
    what: 'Đặt HwSchMode=2 trong GraphicsDrivers. GPU tự quản lý hàng đợi lệnh thay vì kernel.',
    impact: 'Cần khởi động lại máy. Vài driver/GPU cũ có thể lỗi hình hoặc giảm FPS; nếu vậy hãy hoàn tác.',
    ops: [
      { kind: 'reg', path: 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\GraphicsDrivers', name: 'HwSchMode', type: 'DWord', value: 2 }
    ]
  },
  {
    id: 'mouse-accel-off',
    name: 'Tắt tăng tốc chuột',
    group: 'Gaming',
    risk: 'safe',
    restart: false,
    summary: 'Chuột di chuyển 1:1, không bị Windows bù gia tốc.',
    what: 'Đặt MouseSpeed=0, MouseThreshold1=0, MouseThreshold2=0 trong HKCU\\Control Panel\\Mouse.',
    impact: 'Cảm giác chuột chậm hơn ở desktop nhưng chính xác hơn khi aim. Cần đăng nhập lại để áp dụng hoàn toàn.',
    ops: [
      { kind: 'reg', path: 'HKCU:\\Control Panel\\Mouse', name: 'MouseSpeed', type: 'String', value: '0' },
      { kind: 'reg', path: 'HKCU:\\Control Panel\\Mouse', name: 'MouseThreshold1', type: 'String', value: '0' },
      { kind: 'reg', path: 'HKCU:\\Control Panel\\Mouse', name: 'MouseThreshold2', type: 'String', value: '0' }
    ]
  },
  {
    id: 'menu-delay',
    name: 'Bỏ độ trễ menu',
    group: 'Giao diện',
    risk: 'safe',
    restart: false,
    summary: 'Menu chuột phải và Start mở tức thì.',
    what: 'Đặt MenuShowDelay=0 trong HKCU\\Control Panel\\Desktop.',
    impact: 'Không mất chức năng. Menu hiện ngay, không còn khoảng chờ 400ms.',
    ops: [
      { kind: 'reg', path: 'HKCU:\\Control Panel\\Desktop', name: 'MenuShowDelay', type: 'String', value: '0' }
    ]
  },
  {
    id: 'transparency-off',
    name: 'Tắt hiệu ứng trong suốt',
    group: 'Giao diện',
    risk: 'safe',
    restart: false,
    summary: 'Bỏ blur/transparency của Start, taskbar và Settings.',
    what: 'Đặt EnableTransparency=0 trong Themes\\Personalize.',
    impact: 'Giao diện mất hiệu ứng mờ; không ảnh hưởng chức năng. Giảm tải GPU tích hợp.',
    ops: [
      { kind: 'reg', path: 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize', name: 'EnableTransparency', type: 'DWord', value: 0 }
    ]
  },
  {
    id: 'visualfx-performance',
    name: 'Hiệu ứng hình ảnh: Hiệu năng',
    group: 'Giao diện',
    risk: 'caution',
    restart: false,
    summary: 'Tắt animation/shadow để Windows nhẹ hơn.',
    what: 'Đặt VisualFXSetting=2 — Windows dùng cấu hình "Adjust for best performance".',
    impact: 'Mất animation, bóng đổ, preview thumbnail. Cần đăng nhập lại để Explorer áp dụng đủ.',
    ops: [
      { kind: 'reg', path: 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\VisualEffects', name: 'VisualFXSetting', type: 'DWord', value: 2 }
    ]
  },
  {
    id: 'startup-delay-off',
    name: 'Bỏ trễ khởi động app',
    group: 'Hệ thống',
    risk: 'safe',
    restart: true,
    summary: 'App startup không còn bị Windows giữ 10 giây.',
    what: 'Đặt StartupDelayInMSec=0 trong Session Manager.',
    impact: 'Các app khởi động cùng Windows chạy sớm hơn; boot có thể chậm hơn 1–2 giây vì tải song song.',
    ops: [
      { kind: 'reg', path: 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Session Manager', name: 'StartupDelayInMSec', type: 'DWord', value: 0 }
    ]
  },
  {
    id: 'telemetry-off',
    name: 'Tắt telemetry & WAP Push',
    group: 'Riêng tư',
    risk: 'caution',
    restart: false,
    summary: 'Dừng DiagTrack và dmwappushservice, chặn gửi dữ liệu chẩn đoán.',
    what: 'Đặt AllowTelemetry=0, MaxTelemetryAllowed=0; chuyển DiagTrack và dmwappushservice sang Disabled và dừng chúng.',
    impact: 'Windows Update/Feedback Hub mất một phần dữ liệu chẩn đoán. Không ảnh hưởng game hay mạng.',
    ops: [
      { kind: 'reg', path: 'HKLM:\\SOFTWARE\\Policies\\Microsoft\\Windows\\DataCollection', name: 'AllowTelemetry', type: 'DWord', value: 0 },
      { kind: 'reg', path: 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Policies\\DataCollection', name: 'MaxTelemetryAllowed', type: 'DWord', value: 0 },
      { kind: 'svc', name: 'DiagTrack', start: 'Disabled', stop: true },
      { kind: 'svc', name: 'dmwappushservice', start: 'Disabled', stop: true }
    ]
  },
  {
    id: 'xbox-services-off',
    name: 'Tắt dịch vụ Xbox (không dùng Game Pass)',
    group: 'Hệ thống',
    risk: 'risky',
    restart: false,
    summary: 'Dừng 4 dịch vụ Xbox nền nếu bạn không chơi game Microsoft Store.',
    what: 'Chuyển XblAuthManager, XblGameSave, XboxNetApiSvc, XboxGipSvc sang Disabled.',
    impact: 'Xbox app, Game Pass, cloud save và game Microsoft Store sẽ không đăng nhập/chơi được cho tới khi hoàn tác.',
    ops: [
      { kind: 'svc', name: 'XblAuthManager', start: 'Disabled', stop: true },
      { kind: 'svc', name: 'XblGameSave', start: 'Disabled', stop: true },
      { kind: 'svc', name: 'XboxNetApiSvc', start: 'Disabled', stop: true },
      { kind: 'svc', name: 'XboxGipSvc', start: 'Disabled', stop: true }
    ]
  },
  {
    id: 'search-index-off',
    name: 'Tắt Windows Search Indexing',
    group: 'Hệ thống',
    risk: 'risky',
    restart: false,
    summary: 'Dừng WSearch — hết scan đĩa nền, nhưng Start search chậm.',
    what: 'Chuyển WSearch sang Disabled và dừng service.',
    impact: 'Tìm file trong Start/Explorer rất chậm hoặc không ra; Outlook search có thể hỏng. Không ảnh hưởng game.',
    ops: [
      { kind: 'svc', name: 'WSearch', start: 'Disabled', stop: true }
    ]
  },
  {
    id: 'sysmain-off',
    name: 'Tắt SysMain (Superfetch)',
    group: 'Hệ thống',
    risk: 'risky',
    restart: false,
    summary: 'Hết đọc đĩa nền — hợp HDD/SSD yếu, không hợp máy ít RAM.',
    what: 'Chuyển SysMain sang Disabled và dừng service.',
    impact: 'App mở nguội chậm hơn; máy 8GB RAM có thể swap nhiều hơn. SSD khỏe thường không cần SysMain.',
    ops: [
      { kind: 'svc', name: 'SysMain', start: 'Disabled', stop: true }
    ]
  },
  {
    id: 'fax-off',
    name: 'Tắt dịch vụ Fax',
    group: 'Hệ thống',
    risk: 'safe',
    restart: false,
    summary: 'Dịch vụ Fax hầu như không ai dùng trên máy gaming.',
    what: 'Chuyển Fax sang Disabled.',
    impact: 'Không gửi/nhận fax bằng modem được nữa. Không ảnh hưởng in ấn thông thường.',
    ops: [
      { kind: 'svc', name: 'Fax', start: 'Disabled', stop: true }
    ]
  },
  {
    id: 'retail-demo-off',
    name: 'Tắt chế độ Retail Demo',
    group: 'Hệ thống',
    risk: 'safe',
    restart: false,
    summary: 'Tắt dịch vụ demo trưng bày của máy bán lẻ.',
    what: 'Chuyển RetailDemo sang Disabled.',
    impact: 'Không ảnh hưởng máy cá nhân. Chỉ mất chế độ demo cửa hàng.',
    ops: [
      { kind: 'svc', name: 'RetailDemo', start: 'Disabled', stop: true }
    ]
  },
  {
    id: 'remote-registry-off',
    name: 'Tắt Remote Registry',
    group: 'Riêng tư',
    risk: 'safe',
    restart: false,
    summary: 'Chặn sửa registry từ xa — giảm bề mặt tấn công.',
    what: 'Chuyển RemoteRegistry sang Disabled.',
    impact: 'Công cụ quản trị từ xa qua registry (regedit remote, một số agent IT) sẽ không kết nối được.',
    ops: [
      { kind: 'svc', name: 'RemoteRegistry', start: 'Disabled', stop: true }
    ]
  },
  {
    id: 'delivery-optimization',
    name: 'Giới hạn Delivery Optimization',
    group: 'Mạng',
    risk: 'safe',
    restart: false,
    summary: 'Windows Update chỉ tải từ LAN, không chia sẻ ra internet.',
    what: 'Đặt DODownloadMode=1 trong DeliveryOptimization\\Config.',
    impact: 'Tải update có thể chậm hơn nếu không có máy cùng mạng; giảm băng thông nền.',
    ops: [
      { kind: 'reg', path: 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\DeliveryOptimization\\Config', name: 'DODownloadMode', type: 'DWord', value: 1 }
    ]
  },
  {
    id: 'mmcss-games',
    name: 'Ưu tiên MMCSS cho game',
    group: 'Gaming',
    risk: 'safe',
    restart: false,
    summary: 'Game nhận priority cao hơn cho CPU/GPU/IO.',
    what: 'Đặt GPU Priority=8, Priority=6, Scheduling Category=High, SFIO Priority=High trong Multimedia\\SystemProfile\\Tasks\\Games.',
    impact: 'Tác vụ nền (stream, record, browser) bị giảm ưu tiên khi game chạy. Không mất chức năng.',
    ops: [
      { kind: 'reg', path: 'HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Multimedia\\SystemProfile\\Tasks\\Games', name: 'GPU Priority', type: 'DWord', value: 8 },
      { kind: 'reg', path: 'HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Multimedia\\SystemProfile\\Tasks\\Games', name: 'Priority', type: 'DWord', value: 6 },
      { kind: 'reg', path: 'HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Multimedia\\SystemProfile\\Tasks\\Games', name: 'Scheduling Category', type: 'String', value: 'High' },
      { kind: 'reg', path: 'HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Multimedia\\SystemProfile\\Tasks\\Games', name: 'SFIO Priority', type: 'String', value: 'High' }
    ]
  },
  {
    id: 'network-throttling-off',
    name: 'Bỏ giới hạn mạng nền',
    group: 'Mạng',
    risk: 'caution',
    restart: false,
    summary: 'Tắt NetworkThrottlingIndex để game không bị bóp băng thông.',
    what: 'Đặt NetworkThrottlingIndex=-1 (0xFFFFFFFF) trong Multimedia\\SystemProfile.',
    impact: 'App nền có thể chiếm băng thông nhiều hơn khi game chạy. Không làm hỏng kết nối.',
    ops: [
      { kind: 'reg', path: 'HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Multimedia\\SystemProfile', name: 'NetworkThrottlingIndex', type: 'DWord', value: -1 }
    ]
  },
  {
    id: 'copilot-off',
    name: 'Tắt Copilot',
    group: 'Riêng tư',
    risk: 'safe',
    restart: false,
    summary: 'Bỏ nút và policy Copilot trên Windows 11.',
    what: 'Đặt TurnOffWindowsCopilot=1 và ShowCopilotButton=0.',
    impact: 'Không dùng được Copilot tích hợp; không ảnh hưởng ứng dụng khác.',
    ops: [
      { kind: 'reg', path: 'HKCU:\\Software\\Policies\\Microsoft\\Windows\\WindowsCopilot', name: 'TurnOffWindowsCopilot', type: 'DWord', value: 1 },
      { kind: 'reg', path: 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Advanced', name: 'ShowCopilotButton', type: 'DWord', value: 0 }
    ]
  },
  {
    id: 'bing-search-off',
    name: 'Bỏ tìm kiếm Bing trong Start',
    group: 'Riêng tư',
    risk: 'safe',
    restart: false,
    summary: 'Start chỉ tìm trên máy, không gửi truy vấn lên web.',
    what: 'Đặt BingSearchEnabled=0 và IsDynamicSearchBoxEnabled=0.',
    impact: 'Mất kết quả web trong Start menu; tìm file/app vẫn hoạt động.',
    ops: [
      { kind: 'reg', path: 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Search', name: 'BingSearchEnabled', type: 'DWord', value: 0 },
      { kind: 'reg', path: 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\SearchSettings', name: 'IsDynamicSearchBoxEnabled', type: 'DWord', value: 0 }
    ]
  },
  {
    id: 'ads-off',
    name: 'Tắt gợi ý & app tự cài',
    group: 'Riêng tư',
    risk: 'safe',
    restart: false,
    summary: 'Chặn gợi ý Start, app tự cài và mẹo Windows.',
    what: 'Đặt 4 giá trị ContentDeliveryManager về 0: gợi ý, app tự cài, mẹo và đề xuất.',
    impact: 'Start không còn gợi ý app/mẹo; không ảnh hưởng app đã cài.',
    ops: [
      { kind: 'reg', path: 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\ContentDeliveryManager', name: 'SubscribedContent-338388Enabled', type: 'DWord', value: 0 },
      { kind: 'reg', path: 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\ContentDeliveryManager', name: 'SubscribedContent-338389Enabled', type: 'DWord', value: 0 },
      { kind: 'reg', path: 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\ContentDeliveryManager', name: 'SystemPaneSuggestionsEnabled', type: 'DWord', value: 0 },
      { kind: 'reg', path: 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\ContentDeliveryManager', name: 'SilentInstalledAppsEnabled', type: 'DWord', value: 0 }
    ]
  },
  {
    id: 'widgets-off',
    name: 'Tắt Widgets / News',
    group: 'Giao diện',
    risk: 'safe',
    restart: false,
    summary: 'Bỏ bảng tin và widget khỏi taskbar.',
    what: 'Đặt policy Dsh AllowNewsAndInterests=0.',
    impact: 'Không mở được Widgets; taskbar nhẹ hơn.',
    ops: [
      { kind: 'reg', path: 'HKLM:\\SOFTWARE\\Policies\\Microsoft\\Dsh', name: 'AllowNewsAndInterests', type: 'DWord', value: 0 }
    ]
  },
  {
    id: 'chat-taskbar-off',
    name: 'Bỏ Chat khỏi taskbar',
    group: 'Giao diện',
    risk: 'safe',
    restart: false,
    summary: 'Ẩn nút Chat/Teams trên taskbar.',
    what: 'Đặt TaskbarMn=0 trong HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Chat.',
    impact: 'Chỉ mất nút Chat trên taskbar; Teams vẫn mở được từ Start.',
    ops: [
      { kind: 'reg', path: 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Chat', name: 'TaskbarMn', type: 'DWord', value: 0 }
    ]
  }
];
