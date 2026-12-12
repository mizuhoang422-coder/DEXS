#!/usr/bin/env node
'use strict';
/*
 * DEXS — Windows Gaming Optimization Suite
 * file: server.js | runtime: Node.js >= 18 on Windows 10/11 | zero npm dependencies
 * Binds 127.0.0.1 only. Every mutating call needs the session token injected into index.html.
 * Elevation is inherited from Start.bat; read-only views still work without admin.
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawn } = require('child_process');

const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const DATA_DIR = path.join(ROOT, 'data');
const BACKUP_FILE = path.join(DATA_DIR, 'startup-backup.json');
const SNAPSHOT_FILE = path.join(DATA_DIR, 'snapshot.json');
const DISABLED_DIR = path.join(DATA_DIR, 'disabled-startup');
const LOG_FILE = path.join(DATA_DIR, 'action-log.jsonl');
const ERROR_LOG = path.join(DATA_DIR, 'error.log');

const BASE_PORT = Number(process.env.DEXS_PORT || 47821);
let activePort = BASE_PORT;
const TOKEN = process.env.DEXS_TOKEN || crypto.randomBytes(24).toString('hex');
// Cache key for local assets. Each backend launch gets a new value, so the app
// window can never keep running an older app.js/styles.css from a past session.
const BUILD_ID = Date.now().toString(36);

for (const dir of [DATA_DIR, DISABLED_DIR]) {
  fs.mkdirSync(dir, { recursive: true });
}

/* ------------------------------------------------------------------ *
 * PowerShell bridge
 * ------------------------------------------------------------------ */

const PS_HEADER = [
  "$ErrorActionPreference='SilentlyContinue'",
  "$ProgressPreference='SilentlyContinue'",
  "[Console]::OutputEncoding=[System.Text.Encoding]::UTF8",
  ''
].join('\n');

let psSeq = 0;

function ps(script, timeout = 90000) {
  return new Promise((resolve, reject) => {
    const full = PS_HEADER + script;

    /* Windows caps a command line at ~32 767 characters, and -EncodedCommand
     * base64s the UTF-16LE script, so a script past ~12 000 characters dies with
     * spawn ENAMETOOLONG before PowerShell ever starts. Anything that large
     * goes through a temp .ps1 with -File; short scripts keep -EncodedCommand
     * so they never touch the disk. */
    let args;
    let tmpFile = null;
    if (full.length > 8000) {
      tmpFile = path.join(DATA_DIR, `ps-${process.pid}-${++psSeq}.ps1`);
      try {
        // UTF-8 BOM: PowerShell 5.1 reads a BOM-less .ps1 as ANSI and mangles
        // any non-ASCII literal (Vietnamese netsh labels, for one).
        fs.writeFileSync(tmpFile, '\uFEFF' + full, 'utf8');
      } catch (e) {
        return reject(e);
      }
      args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', tmpFile];
    } else {
      const encoded = Buffer.from(full, 'utf16le').toString('base64');
      args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded];
    }

    const child = spawn('powershell.exe', args, { windowsHide: true });
    let out = Buffer.alloc(0);
    let err = '';
    const cleanup = () => {
      if (!tmpFile) return;
      try { fs.unlinkSync(tmpFile); } catch { /* already gone */ }
      tmpFile = null;
    };
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* already gone */ }
      cleanup();
      reject(new Error('PowerShell timed out after ' + timeout + 'ms'));
    }, timeout);

    child.stdout.on('data', (d) => { out = Buffer.concat([out, d]); });
    child.stderr.on('data', (d) => { err += d.toString('utf8'); });
    child.on('error', (e) => { clearTimeout(timer); cleanup(); reject(e); });
    child.on('close', (code) => {
      clearTimeout(timer);
      cleanup();
      const text = out.toString('utf8').replace(/^\uFEFF/, '').trim();
      if (!text) {
        if (code === 0) return resolve('');
        return reject(new Error(err.trim() || ('PowerShell exit ' + code)));
      }
      resolve(text);
    });
  });
}

async function psJson(script, timeout) {
  const text = await ps(script, timeout);
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    throw new Error('PowerShell returned non-JSON: ' + text.slice(0, 500));
  }
}

const asArray = (v) => (v == null ? [] : Array.isArray(v) ? v : [v]);

// Feature module: tweaks, updater, footprint, network, Chrome, Riot pre-flight.
const features = require('./features')({
  ps, psJson, appendLog, isAdmin, ROOT, DATA_DIR,
  TWEAKS: require('./tweaks')
});

/* ------------------------------------------------------------------ *
 * Process knowledge base — every row the UI can show carries an
 * adjacent explanation: what it does, what breaks if it is killed.
 * ------------------------------------------------------------------ */

const RIOT_PROTECTED = new Set([
  'vgc', 'vgk', 'vgtray', 'riotclientservices', 'valorant',
  'valorant-win64-shipping', 'riotclientcrashhandler', 'riotclientux',
  'riotclientuxrenderer', 'vanguard'
]);

const WINDOWS_CORE = new Set([
  'system', 'idle', 'registry', 'memory compression', 'secure system',
  'smss', 'csrss', 'wininit', 'winlogon', 'services', 'lsass', 'lsaiso',
  'svchost', 'dwm', 'fontdrvhost', 'sihost', 'ctfmon', 'explorer',
  'taskhostw', 'runtimebroker', 'searchhost', 'startmenuexperiencehost',
  'shellexperiencehost', 'textinputhost', 'applicationframehost',
  'audiodg', 'spoolsv', 'wuauclt', 'msmpeng', 'nissrv', 'securityhealthservice',
  'securityhealthsystray', 'smartscreen', 'wudfhost', 'conhost', 'dllhost',
  'wmiprvse', 'wmiapsrv', 'searchindexer', 'searchprotocolhost', 'searchfilterhost',
  'inputswitchtoast', 'lockapp', 'useroobebroker', 'wscript', 'node',
  'powershell', 'pwsh', 'crashpad_handler'
]);

// Browser processes that only borrow the app's own window. Killing one is allowed,
// but it must never be presented as a protected system process.
const SELF_WINDOW = new Set(['chrome', 'msedge', 'brave', 'firefox', 'vivaldi']);

// Services DEXS will never offer to change: disabling any of these weakens the OS
// or silently removes malware protection.
const SERVICE_DENY = new Set([
  'windefend', 'wdnissvc', 'sense', 'securityhealthservice', 'mpdefendercore', 'mdcoreSvc',
  'webthreatdefsvc', 'wdfilter', 'wdboot', 'wscsvc', 'mpssvc', 'winmgmt',
  'rpcss', 'dcomlaunch', 'eventlog', 'schedule', 'wuauserv', 'bits', 'usosvc',
  'waasmedicsvc', 'sppsvc', 'cryptsvc', 'trustedinstaller', 'msiserver',
  'gpsvc', 'keysvc', 'samss', 'lsm', 'appinfo', 'brokerinfrastructure',
  'systemeventsbroker', 'coremessagingregistrar', 'statepository',
  'staterepository', 'appxsvc', 'clipSVC', 'clipSvc', 'tokenbroker',
  'themes', 'audiosrv', 'audioendpointbuilder', 'dhcp', 'dnscache', 'nsi',
  'nlasvc', 'netprofm', 'lanmanserver', 'lanmanworkstation', 'profSvc',
  'profsvc', 'usermanager', 'sysmain', 'wpnservice', 'shellhwdetection',
  'camsvc', 'cdpsvc', 'powershell', 'w32time', 'vaultsvc', 'seclogon'
].map((s) => s.toLowerCase()));

const PROCESS_KB = {
  'system': { label: 'Nhân Windows', tone: 'core', what: 'Tiến trình nhân hệ điều hành. Mọi thứ khác chạy bên trên nó.', kill: 'Máy tắt ngay lập tức (bugcheck). Không có cách hoàn tác ngoài khởi động lại.' },
  'registry': { label: 'Bộ nhớ đăng ký', tone: 'core', what: 'Giữ hive registry trong RAM để đọc/ghi cấu hình nhanh.', kill: 'Màn hình xanh 0xC000021A. Máy không khởi động lại bình thường.' },
  'csrss': { label: 'Client/Server Runtime', tone: 'core', what: 'Quản lý console, thread, shutdown của toàn bộ tiến trình user-mode.', kill: 'Màn hình xanh CRITICAL_PROCESS_DIED.' },
  'wininit': { label: 'Windows Initialization', tone: 'core', what: 'Khởi tạo session 0, dịch vụ hệ thống và lsass.', kill: 'Màn hình xanh ngay lập tức.' },
  'winlogon': { label: 'Đăng nhập Windows', tone: 'core', what: 'Xử lý logon, lock screen, chuyển user. Giữ token của phiên đăng nhập.', kill: 'Phiên đăng nhập sập, màn hình khoá, mất việc chưa lưu.' },
  'services': { label: 'Service Control Manager', tone: 'core', what: 'Chủ của mọi dịch vụ Windows (bao gồm vgc của Vanguard).', kill: 'Toàn bộ dịch vụ dừng, mạng và âm thanh mất, máy phải khởi động lại.' },
  'lsass': { label: 'Local Security Authority', tone: 'core', what: 'Xác thực đăng nhập, giữ credential và token phiên.', kill: 'Màn hình xanh + buộc đăng nhập lại. Windows coi đây là sự cố bảo mật.' },
  'svchost': { label: 'Host dịch vụ Windows', tone: 'core', what: 'Một tiến trình gánh nhiều dịch vụ (mạng, update, audio, Bluetooth...). Mỗi instance là một nhóm khác nhau.', kill: 'Mất nhóm dịch vụ đi kèm — thường là mạng, âm thanh hoặc Windows Update. Không nên đụng.' },
  'dwm': { label: 'Desktop Window Manager', tone: 'core', what: 'Tổng hợp (composite) toàn bộ cửa sổ, hiệu ứng và VSync của desktop.', kill: 'Màn hình nhá đen, toàn bộ cửa sổ vẽ lại. Treo game đang chạy fullscreen.' },
  'explorer': { label: 'Windows Explorer', tone: 'shell', what: 'Shell của desktop: taskbar, Start menu, File Explorer, khay hệ thống.', kill: 'Taskbar và desktop biến mất (tự khởi động lại sau vài giây). Ứng dụng đang mở vẫn sống.' },
  'fontdrvhost': { label: 'Font Driver Host', tone: 'core', what: 'Nạp font cho phiên người dùng.', kill: 'Chữ hiển thị sai hoặc mất, ứng dụng có thể treo khi vẽ text.' },
  'sihost': { label: 'Shell Infrastructure Host', tone: 'shell', what: 'Hạ tầng giao diện: Start, taskbar, action center.', kill: 'Taskbar và menu Start ngừng phản hồi tới khi khởi động lại.' },
  'ctfmon': { label: 'CTF Loader', tone: 'shell', what: 'Thanh ngôn ngữ và bộ gõ (Unikey, Telex, bàn phím tiếng Việt).', kill: 'Mất bộ gõ tiếng Việt và chuyển bàn phím cho tới khi đăng nhập lại.' },
  'audiodg': { label: 'Audio Device Graph', tone: 'core', what: 'Xử lý âm thanh chung, là nơi chạy driver âm thanh (APO).', kill: 'Âm thanh tắt trên toàn máy tới khi có ứng dụng phát lại.' },
  'msmpeng': { label: 'Microsoft Defender', tone: 'av', what: 'Engine quét virus thời gian thực của Windows Defender.', kill: 'Defender tự bật lại và ghi cảnh báo bảo mật. Không có lợi ích hiệu năng thực.' },
  'nissrv': { label: 'Defender Network Realtime', tone: 'av', what: 'Kiểm tra lưu lượng mạng theo thời gian thực của Defender.', kill: 'Defender bật lại, có thể kèm cảnh báo trong Security Center.' },
  'securityhealthservice': { label: 'Windows Security', tone: 'av', what: 'Trung tâm Bảo mật Windows, giám sát trạng thái bảo vệ.', kill: 'Biểu tượng khiên mất, trạng thái bảo vệ không còn được báo.' },
  'searchindexer': { label: 'Windows Search', tone: 'caution', what: 'Đánh chỉ mục file để tìm kiếm trong Start/Explorer.', kill: 'Tìm kiếm trong Start chậm và thiếu kết quả. An toàn, tự bật lại sau.' },
  'searchhost': { label: 'Search UI', tone: 'caution', what: 'Giao diện ô tìm kiếm của taskbar.', kill: 'Ô tìm kiếm đóng, mở lại sẽ tự khởi động tiến trình mới.' },
  'runtimebroker': { label: 'Runtime Broker', tone: 'shell', what: 'Cấp quyền cho ứng dụng UWP (Store, Settings, Photos...).', kill: 'Ứng dụng UWP đang mở có thể đóng. Tự khởi động lại.' },
  'dllhost': { label: 'COM Surrogate', tone: 'caution', what: 'Chạy các COM component ngoài process chính (thumbnail, shell extension).', kill: 'Mất thumbnail hoặc một shell extension ngừng chạy. An toàn.' },
  'spoolsv': { label: 'Print Spooler', tone: 'caution', what: 'Hàng đợi in. Từng là bề mặt lỗ hổng (PrintNightmare).', kill: 'Không in được cho tới khi dịch vụ chạy lại. Nếu không dùng máy in, tắt hẳn là hợp lý.' },
  'onedrive': { label: 'OneDrive', tone: 'bloat', what: 'Đồng bộ file OneDrive/SharePoint, thường ngốn RAM và băng thông nền.', kill: 'File ngừng đồng bộ tới khi mở lại OneDrive. Không mất dữ liệu đã có trên đĩa.' },
  'teams': { label: 'Microsoft Teams', tone: 'bloat', what: 'Ứng dụng họp/chat của Microsoft, thường chạy nền sau khi đăng nhập.', kill: 'Mất thông báo cuộc gọi/chat. Dữ liệu không mất.' },
  'ms-teams': { label: 'Microsoft Teams (mới)', tone: 'bloat', what: 'Bản Teams mới (WebView2), chạy nền rất nhiều tiến trình con.', kill: 'Mất thông báo. Không ảnh hưởng hệ thống.' },
  'gamebar': { label: 'Xbox Game Bar', tone: 'bloat', what: 'Overlay quay/chụp và widget Xbox phủ lên game.', kill: 'Mất overlay Win+G và capture. Tăng nhẹ FPS do bớt hook đồ hoạ.' },
  'gamebarftserver': { label: 'Game Bar FullTrust', tone: 'bloat', what: 'Thành phần đặc quyền của Game Bar.', kill: 'Game Bar mất chức năng. Không ảnh hưởng gì khác.' },
  'xboxgamebarwidgets': { label: 'Game Bar Widgets', tone: 'bloat', what: 'Các widget (hiệu năng, âm lượng, gallery) của Game Bar.', kill: 'Widget biến mất. An toàn.' },
  'gamebarpresencewriter': { label: 'Game Bar Presence Writer', tone: 'bloat', what: 'Ghi trạng thái "đang chơi game" cho Xbox social.', kill: 'Không ai thấy bạn online. An toàn.' },
  'phoneexperiencehost': { label: 'Phone Link', tone: 'bloat', what: 'Kết nối điện thoại Android/iOS với PC (thông báo, ảnh).', kill: 'Mất đồng bộ điện thoại. An toàn.' },
  'yourphone': { label: 'Your Phone (cũ)', tone: 'bloat', what: 'Bản cũ của Phone Link.', kill: 'An toàn, không còn được dùng trên bản Windows mới.' },
  'cortana': { label: 'Cortana', tone: 'bloat', what: 'Trợ lý giọng nói của Microsoft.', kill: 'Cortana không mở được. Không ảnh hưởng hệ thống.' },
  'searchapp': { label: 'Cortana Search App', tone: 'bloat', what: 'Vỏ UWP cho tìm kiếm/Cortana.', kill: 'An toàn.' },
  'skypeapp': { label: 'Skype', tone: 'bloat', what: 'Ứng dụng Skype chạy nền.', kill: 'Mất cuộc gọi Skype. Dữ liệu giữ nguyên.' },
  'spotify': { label: 'Spotify', tone: 'bloat', what: 'Ứng dụng nhạc, thường giữ tiến trình nền để phát/điều khiển.', kill: 'Nhạc tắt. Không ảnh hưởng hệ thống.' },
  'discord': { label: 'Discord', tone: 'caution', what: 'Chat thoại và overlay trong game. Overlay hook vào tiến trình game.', kill: 'Mất thoại và overlay. Nếu đang gọi nhóm thì mất kết nối.' },
  'steam': { label: 'Steam', tone: 'caution', what: 'Client Steam, gồm overlay và downloader nền.', kill: 'Steam đóng, game đang chạy qua Steam có thể thoát theo. Không nên tắt khi đang chơi.' },
  'steamwebhelper': { label: 'Steam WebHelper', tone: 'bloat', what: 'Chromium nhúng của Steam cho store/library. Thường ngốn 200-600 MB.', kill: 'Giao diện Steam trắng cho tới khi khởi động lại. Game đang chạy không bị ảnh hưởng.' },
  'epicgameslauncher': { label: 'Epic Games Launcher', tone: 'bloat', what: 'Launcher Epic + trợ lý update nền.', kill: 'Epic đóng. Game đang chạy có thể bị ảnh hưởng.' },
  'battle.net': { label: 'Battle.net', tone: 'caution', what: 'Launcher Blizzard.', kill: 'Launcher đóng, game Blizzard đang chạy có thể thoát.' },
  'riotclientservices': { label: 'Riot Client', tone: 'riot', what: 'Xác thực và cập nhật cho mọi game Riot. Là cổng đăng nhập của VALORANT.', kill: 'VALORANT không đăng nhập được cho tới khi mở lại. Riot Client tự khởi động lại.' },
  'vgc': { label: 'Vanguard Client', tone: 'riot', what: 'Dịch vụ kernel-level của Vanguard, chạy dưới dạng Windows service (tự động).', kill: 'VALORANT báo lỗi Vanguard và đóng game. Dịch vụ tự bật lại sau reboot. Không bao giờ tắt khi đang chơi.' },
  'vgk': { label: 'Vanguard Driver', tone: 'riot', what: 'Driver chống gian lận mức kernel, nạp lúc boot.', kill: 'Game Riot từ chối khởi động. Cần reboot để nạp lại.' },
  'vgtray': { label: 'Vanguard Tray', tone: 'riot', what: 'Biểu tượng Vanguard trong khay hệ thống, hiển thị trạng thái bảo vệ.', kill: 'Chỉ mất biểu tượng. Nhưng không có lý do để tắt.' },
  'valorant': { label: 'VALORANT', tone: 'riot', what: 'Tiến trình game chính.', kill: 'Đóng game ngay, mất trận đang chơi và có thể bị phạt AFK.' },
  'valorant-win64-shipping': { label: 'VALORANT (Unreal)', tone: 'riot', what: 'Binary Unreal Engine của game — đây mới là tiến trình render thật.', kill: 'Game sập. Trận đang chơi mất kết nối.' },
  'chrome': { label: 'Google Chrome', tone: 'self', what: 'Trình duyệt. Ở chế độ DEXS, cửa sổ này chính là giao diện ứng dụng đang mở.', kill: 'Cửa sổ DEXS đóng ngay và mọi tab Chrome khác cũng đóng. Server vẫn chạy nền — mở lại bằng Start.bat. Đây là cách giải phóng RAM nhiều nhất trên máy này.' },
  'node': { label: 'DEXS Server', tone: 'self', what: 'Backend của ứng dụng này.', kill: 'Toàn bộ API ngừng, giao diện mất dữ liệu.' },
  'powershell': { label: 'PowerShell', tone: 'self', what: 'Tiến trình con DEXS dùng để đọc trạng thái hệ thống.', kill: 'Một lệnh đang chạy bị huỷ; lần bấm sau sẽ tạo tiến trình mới.' },
  'pwsh': { label: 'PowerShell 7', tone: 'self', what: 'Shell hiện đại, có thể là terminal của chính bạn.', kill: 'Mất phiên terminal đang mở.' },
  'applicationframehost': { label: 'App Frame Host', tone: 'shell', what: 'Khung cửa sổ cho ứng dụng UWP.', kill: 'Cửa sổ UWP đang mở có thể đóng. Tự khởi động lại.' },
  'shellexperiencehost': { label: 'Shell Experience', tone: 'shell', what: 'Action Center, bảng âm lượng, Wi-Fi, pin.', kill: 'Bảng cài đặt nhanh không mở được tới khi khởi động lại.' },
  'startmenuexperiencehost': { label: 'Start Menu', tone: 'shell', what: 'Menu Start.', kill: 'Start không mở được, tự khởi động lại khi bấm phím Windows.' },
  'textinputhost': { label: 'Text Input Host', tone: 'shell', what: 'Bàn phím cảm ứng và bảng emoji.', kill: 'Bảng emoji không mở. An toàn.' },
  'lockapp': { label: 'Lock Screen', tone: 'shell', what: 'Màn hình khoá.', kill: 'Màn hình khoá trắng. Không ảnh hưởng phiên đang dùng.' },
  'wuauclt': { label: 'Windows Update', tone: 'caution', what: 'Tác vụ cập nhật Windows chạy nền.', kill: 'Bản update đang tải bị huỷ, sẽ chạy lại theo lịch.' },
  'trustedinstaller': { label: 'TrustedInstaller', tone: 'core', what: 'Chủ sở hữu component Windows, cài/gỡ bản vá.', kill: 'Cài đặt Windows có thể hỏng giữa chừng. Không nên đụng.' },
  'smartscreen': { label: 'SmartScreen', tone: 'av', what: 'Chặn file/app chưa được ký hoặc có tiếng xấu.', kill: 'Mất lớp lọc khi tải file. Tự bật lại.' },
  'securityhealthsystray': { label: 'Security Tray', tone: 'av', what: 'Biểu tượng khiên trong khay hệ thống.', kill: 'Chỉ mất biểu tượng.' },
  'nvidia share': { label: 'NVIDIA Share', tone: 'bloat', what: 'Overlay GeForce Experience (quay, filter, instant replay).', kill: 'Mất overlay và phím tắt quay. Tăng nhẹ FPS.' },
  'nvcontainer': { label: 'NVIDIA Container', tone: 'caution', what: 'Dịch vụ nền của driver NVIDIA (telemetry, telemetry, update check).', kill: 'Mất một số tính năng của GeForce Experience. Driver vẫn chạy.' },
  'amdow': { label: 'AMD Overlay', tone: 'bloat', what: 'Overlay của AMD Adrenalin.', kill: 'Mất overlay. Driver vẫn chạy.' },
  'igfxem': { label: 'Intel Graphics Command', tone: 'caution', what: 'Tiện ích điều khiển đồ hoạ Intel, hook phím tắt.', kill: 'Mất phím tắt và bảng điều khiển Intel. Xuất hình vẫn hoạt động.' },
  'lightroom': { label: 'Adobe Lightroom', tone: 'bloat', what: 'Ứng dụng ảnh Adobe, thường giữ tiến trình nền sau khi đóng.', kill: 'Lightroom đóng, catalog vẫn an toàn trên đĩa.' },
  'adobe creative cloud': { label: 'Adobe Creative Cloud', tone: 'bloat', what: 'Launcher và updater của bộ Adobe.', kill: 'Không cập nhật/đồng bộ Creative Cloud. Ứng dụng Adobe đã cài vẫn mở được.' },
  'ccxprocess': { label: 'Adobe CCX Process', tone: 'bloat', what: 'Tiến trình nền cho Creative Cloud libraries.', kill: 'An toàn, không mất dữ liệu.' },
  'nodejs': { label: 'Node.js', tone: 'caution', what: 'Runtime JavaScript, có thể là công cụ dev của bạn.', kill: 'Tiến trình dev đang chạy có thể mất.' },
  'git': { label: 'Git', tone: 'caution', what: 'Tiến trình Git (GUI hoặc hook).', kill: 'Có thể huỷ thao tác Git đang chạy dở.' },
  'openvpn': { label: 'OpenVPN', tone: 'caution', what: 'Đường hầm VPN.', kill: 'Mất kết nối VPN, mọi traffic về mạng gốc.' },
  'wireshark': { label: 'Wireshark', tone: 'caution', what: 'Bắt gói tin.', kill: 'Mất capture đang chạy (file .pcapng dở dang).' },
  'everything': { label: 'Everything', tone: 'safe', what: 'Chỉ mục tên file, rất nhẹ.', kill: 'Mất tìm kiếm tức thời. Chỉ mục giữ nguyên.' },
  'ccleaner': { label: 'CCleaner', tone: 'bloat', what: 'Tiện ích dọn dẹp của bên thứ ba, thường chạy monitor nền.', kill: 'An toàn. DEXS tự làm phần dọn dẹp cần thiết.' },
  'dwservice': { label: 'DWService Agent', tone: 'caution', what: 'Agent điều khiển từ xa.', kill: 'Mất kết nối điều khiển từ xa.' },
  'anydesk': { label: 'AnyDesk', tone: 'caution', what: 'Điều khiển từ xa.', kill: 'Mất phiên hỗ trợ đang mở.' },
  'teamviewer': { label: 'TeamViewer', tone: 'caution', what: 'Điều khiển từ xa.', kill: 'Mất phiên hỗ trợ đang mở.' },
  'vlc': { label: 'VLC', tone: 'safe', what: 'Trình phát media.', kill: 'Video/audio đang phát dừng.' },
  'msedgewebview2': { label: 'WebView2', tone: 'caution', what: 'Nhân Chromium nhúng cho ứng dụng khác (Teams, Widgets).', kill: 'Ứng dụng chủ có thể mất giao diện.' },

  'opencode': { label: 'OpenCode agent', tone: 'caution', what: 'Phiên trợ lý lập trình đang chạy trên máy này. Đây là tiến trình điều khiển terminal hiện tại.', kill: 'Phiên làm việc dừng ngay và mọi tác vụ đang chạy dở bị huỷ. Chỉ tắt khi bạn chủ động kết thúc phiên.' },
  'opencode-cli': { label: 'OpenCode CLI', tone: 'caution', what: 'Tiến trình CLI của OpenCode (bản Oven). Nặng RAM khi mở nhiều phiên.', kill: 'Phiên CLI đang mở đóng lại; lịch sử phiên vẫn nằm trên đĩa.' },
  'wallpaper64': { label: 'Wallpaper Engine', tone: 'bloat', what: 'Hình nền động trên desktop. Render liên tục bằng GPU ngay cả khi bạn đang chơi.', kill: 'Hình nền động dừng, desktop về ảnh tĩnh. Không ảnh hưởng gì khác — đây là mục nên tắt trước khi vào game.' },
  'wallpaperservice32': { label: 'Wallpaper Engine Service', tone: 'bloat', what: 'Dịch vụ nền của Wallpaper Engine, giữ hình nền động sau khi đăng nhập.', kill: 'Hình nền động không tự khôi phục cho tới khi mở lại Wallpaper Engine.' },
  'douyin_guard': { label: 'Douyin Guard', tone: 'bloat', what: 'Tiến trình khởi động/bảo vệ của ứng dụng Douyin (TikTok) cài trên máy.', kill: 'Ứng dụng Douyin không tự chạy nền. Không ảnh hưởng hệ thống.' },
  'unlimitedcode': { label: 'Unlimited Code', tone: 'caution', what: 'Ứng dụng không có trong danh mục của DEXS; tên và nhà phát hành là dữ liệu thật đọc từ hệ thống.', kill: 'Ứng dụng đóng lại; dữ liệu chưa lưu có thể mất.' },
  'warp-svc': { label: 'Cloudflare WARP', tone: 'caution', what: 'Dịch vụ VPN Cloudflare WARP (1.1.1.1) chạy nền ở mức hệ thống.', kill: 'Mất đường hầm VPN, toàn bộ traffic về mạng gốc của nhà mạng.' },
  'ultraviewer_service': { label: 'UltraViewer Service', tone: 'caution', what: 'Dịch vụ điều khiển từ xa UltraViewer, cho phép người khác truy cập máy này.', kill: 'Máy không còn nhận phiên hỗ trợ từ xa cho tới khi dịch vụ chạy lại.' },
  'igfxcuiservice': { label: 'Intel Graphics Command', tone: 'caution', what: 'Thành phần điều khiển đồ hoạ Intel chạy nền, giữ phím tắt và profile màu.', kill: 'Mất bảng điều khiển và phím tắt Intel. Xuất hình và driver vẫn hoạt động.' },
  'lms': { label: 'Intel LMS', tone: 'caution', what: 'Intel Local Manageability Service — quản lý từ xa cấp phần cứng (AMT).', kill: 'Mất kênh quản lý từ xa của Intel. Không ảnh hưởng hiển thị hay hiệu năng.' },
  'jhi_service': { label: 'Intel DAL', tone: 'caution', what: 'Intel Dynamic Application Loader, chạy ứng dụng tin cậy trong chipset.', kill: 'Một số tính năng bảo mật của Intel ngừng; hệ thống vẫn chạy bình thường.' },
  'ipf_uf': { label: 'Intel IPF', tone: 'caution', what: 'Intel Platform Filter — bộ lọc sự kiện nền tảng.', kill: 'Mất một lớp telemetry của Intel. Không ảnh hưởng hiệu năng.' },
  'intelcphdcpsvc': { label: 'Intel HDC Service', tone: 'caution', what: 'Dịch vụ Intel Platform Trust/HDCP cho nội dung được bảo vệ.', kill: 'Một số nội dung DRM (phim bản quyền) có thể không phát được.' },
  'intelcphecisvc': { label: 'Intel HECI Service', tone: 'caution', what: 'Giao tiếp giữa hệ điều hành và chipset Intel (HECI).', kill: 'Công cụ Intel mất kênh giao tiếp với chipset; hệ thống vẫn chạy.' },
  'rtkbtmanserv': { label: 'Realtek Bluetooth Manager', tone: 'caution', what: 'Quản lý Bluetooth của Realtek trên bo mạch.', kill: 'Mất quản lý thiết bị Bluetooth; tai nghe/chuột Bluetooth đang kết nối có thể rớt.' },
  'wlanext': { label: 'WLAN Extensibility', tone: 'caution', what: 'Tiện ích mở rộng WLAN của Windows cho các tính năng Wi-Fi nâng cao.', kill: 'Một số tính năng Wi-Fi (hosted network, chẩn đoán) ngừng. Kết nối hiện tại thường vẫn giữ.' },
  'presentationfontcache': { label: 'Font Cache (trình chiếu)', tone: 'caution', what: 'Bộ nhớ đệm font cho trình chiếu và ứng dụng Office.', kill: 'Windows dựng lại cache khi cần; lần mở đầu chậm vài giây.' },
  'dashost': { label: 'Device Association Host', tone: 'caution', what: 'Máy chủ ghép nối thiết bị ngoại vi (chuột, bàn phím, tai nghe).', kill: 'Thiết bị ngoại vi có thể mất trạng thái kết nối cho tới khi khôi phục.' },
  'pushnotificationslongrunningtask': { label: 'Push Notifications', tone: 'bloat', what: 'Tác vụ nền đẩy thông báo toast của Windows.', kill: 'Mất thông báo bật lên ở góc màn hình. Không ảnh hưởng gì khác.' },
  'oneapp.igcc.winservice': { label: 'Intel Graphics Center Service', tone: 'caution', what: 'Dịch vụ nền của Intel Graphics Command Center.', kill: 'Bảng điều khiển Intel không mở được; driver vẫn chạy.' },
  'wmiregistrationservice': { label: 'WMI Registration', tone: 'caution', what: 'Đăng ký WMI provider của Windows, dùng bởi công cụ quản lý và DEXS.', kill: 'Một số công cụ không đọc được thông tin hệ thống cho tới khi khởi động lại.' },
  'mpdefendercoreservice': { label: 'Defender Core Service', tone: 'av', what: 'Lõi của Microsoft Defender, giữ engine quét hoạt động.', kill: 'Defender tự khôi phục và ghi cảnh báo bảo mật. Không có lợi ích hiệu năng thực.' },
  'defenderaiplatformhost': { label: 'Defender AI Platform', tone: 'av', what: 'Nền tảng học máy của Microsoft Defender để nhận diện mẫu mới.', kill: 'Defender mất một lớp phát hiện và tự khôi phục tiến trình.' },
  'defendersessionhelper': { label: 'Defender Session Helper', tone: 'av', what: 'Thành phần phiên của Microsoft Defender.', kill: 'Defender tự khôi phục; không có lợi ích hiệu năng.' },
  'ngciso': { label: 'Windows Hello (NGC)', tone: 'core', what: 'Tiến trình cô lập container chứng thực Windows Hello — PIN, vân tay, khoá bảo mật. Chạy dưới SYSTEM từ System32.', kill: 'Đăng nhập bằng PIN/vân tay có thể treo tới lần khởi động sau. Không có lợi ích hiệu năng, chỉ 4 MB.' },
  'cnab4rpd': { label: 'Canon LBP2900 driver', tone: 'caution', what: 'Tiến trình in của driver Canon LBP2900 (gói cnab4std.inf), chạy trong spoolsv.exe — chỉ sống khi spooler đang giữ driver này.', kill: 'In sang máy Canon LBP2900 dừng tới khi spooler nạp lại driver. Không liên quan tới game hay RAM. Tắt Print Spooler mới là cách tắt hẳn, và khi đó mất toàn bộ tính năng in.' }
};

const INSTALLED_ON_HDD_NOTE = 'VALORANT đang nằm trên ổ HDD (D:). Đây là nguyên nhân stutter lớn nhất khi vào trận: Unreal phải stream texture từ đĩa cơ.';

function detectTone(name, kb, memMB) {
  if (kb) return kb.tone;
  if (RIOT_PROTECTED.has(name)) return 'riot';
  if (WINDOWS_CORE.has(name)) return 'core';
  if (memMB > 900) return 'caution';
  return 'unknown';
}

/* ------------------------------------------------------------------ *
 * Small utilities
 * ------------------------------------------------------------------ */

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function readJsonFile(file, fallback) {
  try {
    const raw = await fs.promises.readFile(file, 'utf8');
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

async function writeJsonFile(file, value) {
  const tmp = file + '.tmp';
  await fs.promises.writeFile(tmp, JSON.stringify(value, null, 2), 'utf8');
  await fs.promises.rename(tmp, file);
}

async function appendLog(entry) {
  const line = JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n';
  try { await fs.promises.appendFile(LOG_FILE, line, 'utf8'); } catch { /* log is best effort */ }
}

function logError(err) {
  const line = `[${new Date().toISOString()}] ${err && err.stack ? err.stack : String(err)}\n`;
  try { fs.appendFileSync(ERROR_LOG, line, 'utf8'); } catch { /* nothing left to do */ }
}

/* ------------------------------------------------------------------ *
 * Process sampling with CPU deltas
 * ------------------------------------------------------------------ */

const procCache = { at: 0, list: [], totalCpu: 0, inflight: null };
let lastSample = null;

const PS_PROCESSES = `
$list = foreach ($p in Get-Process) {
  if ($p.Id -le 4 -or $p.ProcessName -eq 'Idle') { continue }
  $path = $null; $company = $null; $desc = $null; $started = $null
  try { $path = $p.Path } catch { }
  try { $company = $p.Company } catch { }
  try { $desc = $p.Description } catch { }
  try { $started = $p.StartTime.ToUniversalTime().ToString('o') } catch { }
  [pscustomobject]@{
    pid = $p.Id
    name = $p.ProcessName
    memMB = [math]::Round($p.WorkingSet64 / 1MB, 1)
    cpuSec = [math]::Round($p.TotalProcessorTime.TotalSeconds, 2)
    threads = $p.Threads.Count
    handles = $p.HandleCount
    path = $path
    company = $company
    desc = $desc
    started = $started
  }
}
ConvertTo-Json -InputObject @($list) -Compress -Depth 3
`;

async function sampleProcesses(force = false) {
  const t0 = Date.now();
  if (!force && procCache.list.length && t0 - procCache.at < 1800) {
    return procCache.list;
  }
  // The page's /api/state and the diagnosis engine both sample at boot. Sharing
  // the in-flight run keeps the 4-thread box from spawning two 6 s PS walks.
  if (!force && procCache.inflight) return procCache.inflight;
  procCache.inflight = runProcessSample().finally(() => { procCache.inflight = null; });
  return procCache.inflight;
}

async function runProcessSample() {
  const raw = await psJson(PS_PROCESSES, 45000);
  // Timestamp after the call, not before: PowerShell takes seconds to walk every
  // process, and using the entry time would stretch dt and flatten every CPU%.
  const now = Date.now();
  const list = asArray(raw).filter((p) => p && p.pid);
  const cores = os.cpus().length || 4;
  const prev = lastSample;
  let totalCpu = 0;

  for (const p of list) {
    let cpu = 0;
    if (prev && prev.map.has(p.pid)) {
      const before = prev.map.get(p.pid);
      const dt = (now - prev.at) / 1000;
      const dcpu = Math.max(0, p.cpuSec - before.cpuSec);
      if (dt > 0.2) cpu = (dcpu / dt / cores) * 100;
    }
    p.cpu = Math.round(cpu * 10) / 10;
    totalCpu += p.cpu;
  }

  lastSample = { at: now, map: new Map(list.map((p) => [p.pid, { cpuSec: p.cpuSec }])) };
  procCache.at = now;
  procCache.totalCpu = totalCpu;
  procCache.list = list;
  return list;
}

const BACKGROUND_PATTERN = /(widgets?|xbox|gamebar|yourphone|phoneexperience|cortana|teams|skype|onedrive|spotify|updater|update|adobe|ccx|creativecloud|ccleaner|solitaire|clipchamp|news|weather|maps|feedback|telemetry|officeclicktorun|edgeupdate|googleupdate)/i;

function classify(p) {
  const raw = String(p.name || '').toLowerCase();
  const name = raw.replace(/\.exe$/, '');
  let kb = PROCESS_KB[name] || null;

  // Unknown executables that match the background-app family get a real verdict instead of "chưa rõ".
  if (!kb && BACKGROUND_PATTERN.test(name) && !WINDOWS_CORE.has(name)) {
    kb = {
      label: 'Ứng dụng nền',
      tone: 'bloat',
      what: 'Ứng dụng hoặc trình cập nhật của bên thứ ba, không thuộc thành phần hệ thống.',
      kill: 'Ứng dụng đó mất chức năng nền (đồng bộ, thông báo, cập nhật) cho tới khi bạn mở lại. Dữ liệu trên đĩa không bị ảnh hưởng.'
    };
  }

  const tone = detectTone(name, kb, p.memMB || 0);

  let verdict = 'unknown';
  if (tone === 'core' || tone === 'av') verdict = 'protected';
  else if (!kb && WINDOWS_CORE.has(name)) verdict = 'protected';
  else if (name === 'node' || name === 'nodejs') verdict = 'protected';
  else if (SELF_WINDOW.has(name)) verdict = 'caution';
  else if (tone === 'riot' || RIOT_PROTECTED.has(name)) verdict = 'riot';
  else if (tone === 'shell' || tone === 'self') verdict = 'caution';
  else if (tone === 'bloat' || tone === 'safe') verdict = 'safe';
  else if (tone === 'caution') verdict = 'caution';
  else if (/(service|svc|agent|broker|helper|daemon)$/i.test(name)) verdict = 'caution';

  if (verdict === 'unknown' && p.path && /\\windows\\/i.test(p.path)) verdict = 'caution';
  if (verdict === 'unknown' && (p.memMB || 0) < 60) verdict = 'unknown';

  return {
    ...p,
    name,
    verdict,
    tone,
    kbLabel: kb ? kb.label : (RIOT_PROTECTED.has(name) ? 'Riot / Vanguard' : 'Chưa phân loại'),
    what: kb ? kb.what : null,
    ifKilled: kb ? kb.kill : null
  };
}

/* ------------------------------------------------------------------ *
 * System state
 * ------------------------------------------------------------------ */

let adminCache = null;

async function isAdmin() {
  if (adminCache !== null) return adminCache;
  try {
    const text = await ps(`$id=[Security.Principal.WindowsIdentity]::GetCurrent();$pr=[Security.Principal.WindowsPrincipal]::new($id);if($pr.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)){'YES'}else{'NO'}`, 20000);
    adminCache = text.trim() === 'YES';
  } catch {
    adminCache = false;
  }
  return adminCache;
}

const PS_STATE = `
$os = Get-CimInstance Win32_OperatingSystem
$cs = Get-CimInstance Win32_ComputerSystem
$cpu = Get-CimInstance Win32_Processor | Select-Object -First 1
$d = Get-CimInstance Win32_LogicalDisk -Filter "DeviceID='D:'"
$perf = $null
try {
  $perf = Get-CimInstance Win32_PerfFormattedData_PerfOS_Processor -Filter "Name='_Total'" -ErrorAction Stop
} catch { }
$cpuLoad = 0
if ($perf) { $cpuLoad = [int]$perf.PercentProcessorTime }
$plan = (powercfg /getactivescheme | Out-String).Trim()
$planName = ''
if ($plan -match '\\(([^)]+)\\)') { $planName = $matches[1] }
[pscustomobject]@{
  host = $cs.Name
  user = $env:USERNAME
  os = $os.Caption
  build = $os.BuildNumber
  version = $os.Version
  cpuName = ($cpu.Name -replace '\\s+', ' ').Trim()
  cores = $cpu.NumberOfCores
  threads = $cpu.NumberOfLogicalProcessors
  ramTotalGB = [math]::Round($cs.TotalPhysicalMemory / 1GB, 1)
  ramFreeGB = [math]::Round($os.FreePhysicalMemory / 1MB, 1)
  ramUsedPct = [math]::Round((1 - ($os.FreePhysicalMemory / $os.TotalVisibleMemorySize)) * 100, 1)
  uptimeH = [math]::Round(((Get-Date) - $os.LastBootUpTime).TotalHours, 1)
  dFreeGB = [math]::Round($d.FreeSpace / 1GB, 1)
  dTotalGB = [math]::Round($d.Size / 1GB, 1)
  processCount = @(Get-Process).Count
  cpuLoadPct = $cpuLoad
  powerPlan = $planName
} | ConvertTo-Json -Compress -Depth 3
`;

/* PS_STATE is a ~2 s CIM walk. The page calls /api/state at boot while the
 * diagnosis engine calls getSystemState() at the same moment; without this both
 * spawn their own copy. One 4 s cache plus an in-flight promise collapses them. */
const baseStateCache = { at: 0, data: null, inflight: null };

async function readBaseState() {
  if (baseStateCache.data && Date.now() - baseStateCache.at < 4000) return baseStateCache.data;
  if (baseStateCache.inflight) return baseStateCache.inflight;
  baseStateCache.inflight = psJson(PS_STATE, 30000).then((data) => {
    baseStateCache.data = data;
    baseStateCache.at = Date.now();
    return data;
  }).finally(() => { baseStateCache.inflight = null; });
  return baseStateCache.inflight;
}

async function getSystemState() {
  // Every piece below is independent, and each one spawns its own PowerShell.
  // Run them side by side: on a 4-thread box the wall clock is the slowest call
  // instead of the sum, which is what made the first paint wait ~16 s.
  const baseP = readBaseState();
  const startupP = startupInventory();
  const adminP = isAdmin();

  if (!lastSample) {
    await sampleProcesses(true);
    await sleep(450);
  }
  const [base, startup, admin, procs] = await Promise.all([
    baseP,
    startupP,
    adminP,
    sampleProcesses().then((list) => list.map(classify))
  ]);

  const cpuPct = base.cpuLoadPct != null
    ? Math.min(100, Math.round(Number(base.cpuLoadPct) * 10) / 10)
    : Math.min(100, Math.round((procCache.totalCpu || 0) * 10) / 10);
  const enabledStartup = startup.items.filter((i) => i.state === 'enabled');

  const advice = [];
  const onedrive = procs.find((p) => p.name === 'onedrive');
  if (onedrive) advice.push({ tone: 'warn', text: `OneDrive đang chạy nền (${onedrive.memMB} MB). Nếu không dùng đồng bộ, tắt nó giải phóng RAM và băng thông.` });
  if (procs.filter((p) => p.name === 'chrome').length > 12) advice.push({ tone: 'warn', text: `Chrome đang có ${procs.filter((p) => p.name === 'chrome').length} tiến trình. Đóng bớt tab trước khi vào game.` });
  const steamWeb = procs.find((p) => p.name === 'steamwebhelper');
  if (steamWeb && steamWeb.memMB > 300) advice.push({ tone: 'info', text: 'Steam WebHelper ngốn nhiều RAM cho giao diện store; đóng cửa sổ Steam trước khi chơi.' });
  if (base.ramUsedPct > 78) advice.push({ tone: 'bad', text: `RAM đang dùng ${base.ramUsedPct}%. Với 12 GB, mức trên 80% gây swap và stutter.` });
  advice.push({ tone: 'info', text: INSTALLED_ON_HDD_NOTE });

  return {
    ...base,
    cpuPct,
    admin,
    processCount: procs.length,
    processes: procs,
    startupCount: enabledStartup.length,
    startupTotal: startup.items.length,
    startupItems: startup.items,
    advice
  };
}

/* Startup inventory is ~2 s of registry + tasks + services and is read by the
 * state call, the startup view and the diagnosis engine. One 30 s cache keeps
 * those from scanning the same keys three times; actions invalidate it. */
const startupCache = { at: 0, data: null };

async function startupInventory(force = false) {
  if (!force && startupCache.data && Date.now() - startupCache.at < 30000) {
    return startupCache.data;
  }
  const data = await scanStartup().catch(() => ({ items: [] }));
  startupCache.data = data;
  startupCache.at = Date.now();
  return data;
}

function invalidateStartup() {
  startupCache.at = 0;
  startupCache.data = null;
}

/* ------------------------------------------------------------------ *
 * Startup inventory
 * ------------------------------------------------------------------ */

const PS_STARTUP_REG = `
$keys = @(
  'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run',
  'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\RunOnce',
  'HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run',
  'HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\RunOnce',
  'HKLM:\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Run',
  'HKLM:\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\RunOnce'
)
$items = @()
foreach ($k in $keys) {
  $props = Get-ItemProperty -Path $k -ErrorAction SilentlyContinue
  if ($null -eq $props) { continue }
  foreach ($p in $props.PSObject.Properties) {
    if ($p.Name -like 'PS*') { continue }
    $items += [pscustomobject]@{
      kind = 'registry'
      name = $p.Name
      command = [string]$p.Value
      location = ($k -replace ':', '')
      key = $k
    }
  }
}
ConvertTo-Json -InputObject @($items) -Compress -Depth 4
`;

const PS_STARTUP_FOLDER = `
$folders = @(
  @{ path = [Environment]::GetFolderPath('Startup'); label = 'Startup (nguoi dung)' },
  @{ path = [Environment]::GetFolderPath('CommonStartup'); label = 'Startup (toan may)' }
)
$items = @()
foreach ($f in $folders) {
  if (-not (Test-Path -LiteralPath $f.path)) { continue }
  foreach ($file in Get-ChildItem -LiteralPath $f.path -File -ErrorAction SilentlyContinue) {
    if ($file.Name -eq 'desktop.ini') { continue }
    $items += [pscustomobject]@{
      kind = 'folder'
      name = $file.BaseName
      command = $file.FullName
      location = $f.label
      folder = $f.path
      file = $file.Name
    }
  }
}
ConvertTo-Json -InputObject @($items) -Compress -Depth 4
`;

const PS_STARTUP_TASK = `
$items = @()
foreach ($t in Get-ScheduledTask) {
  if ($t.TaskPath -like '\\Microsoft\\*') { continue }
  $hit = $false
  foreach ($tr in $t.Triggers) {
    $cn = ''
    try { $cn = $tr.CimClass.CimClassName } catch { }
    if ($cn -match 'Logon|Boot') { $hit = $true }
  }
  if (-not $hit) { continue }
  $acts = @()
  foreach ($a in $t.Actions) { $acts += ((($a.Execute + ' ' + $a.Arguments)).Trim()) }
  $items += [pscustomobject]@{
    kind = 'task'
    name = $t.TaskName
    command = ($acts -join ' | ')
    location = $t.TaskPath
    state = [string]$t.State
  }
}
ConvertTo-Json -InputObject @($items) -Compress -Depth 4
`;

const PS_STARTUP_SVC = `
$items = @()
foreach ($s in Get-CimInstance Win32_Service) {
  if ($s.StartMode -ne 'Auto') { continue }
  $p = [string]$s.PathName
  if ($p -match '^"?C:\\\\Windows\\\\') { continue }
  if ($p -match '\\\\drivers\\\\') { continue }
  if (-not $p) { continue }
  $items += [pscustomobject]@{
    kind = 'service'
    name = $s.Name
    displayName = $s.DisplayName
    command = $p
    location = 'Windows Service'
    state = [string]$s.State
    startMode = [string]$s.StartMode
  }
}
ConvertTo-Json -InputObject @($items) -Compress -Depth 4
`;

function extractExe(command) {
  if (!command) return null;
  const m = command.match(/^\s*"([^"]+\.exe)"|^\s*([^\s]+\.exe)/i);
  return m ? (m[1] || m[2]) : null;
}

const STARTUP_KB = [
  { re: /onedrive/i, impact: 'high', what: 'Đồng bộ OneDrive/SharePoint. Nạp shell extension vào Explorer và giữ kết nối mạng thường trực.', breaks: 'File ngừng đồng bộ cho tới khi mở OneDrive lại. Không mất dữ liệu đã có trên ổ đĩa.', how: 'Mở OneDrive → Settings → bỏ "Start OneDrive automatically".' },
  { re: /teams|ms-teams/i, impact: 'high', what: 'Microsoft Teams khởi động cùng Windows để nhận cuộc gọi.', breaks: 'Không nhận thông báo/cuộc gọi Teams khi chưa mở app. Dữ liệu chat không mất.', how: 'Trong Teams: Settings → General → bỏ "Auto-start Teams".' },
  { re: /discord/i, impact: 'high', what: 'Discord + overlay hook vào tiến trình game.', breaks: 'Mất thoại/overlay khi chưa mở lại. Nếu đang gọi nhóm, mất kết nối.', how: 'Discord → User Settings → Windows Settings → tắt "Open Discord".' },
  { re: /steam/i, impact: 'high', what: 'Steam client và downloader nền.', breaks: 'Steam không tự mở; game qua Steam cần mở Steam trước.', how: 'Steam → Settings → Interface → tắt "Run Steam when my computer starts".' },
  { re: /epic/i, impact: 'medium', what: 'Epic Games Launcher + trợ lý cập nhật.', breaks: 'Không auto-update game Epic. Launcher vẫn mở tay được.', how: 'Epic → Settings → bỏ "Run when my computer starts".' },
  { re: /spotify/i, impact: 'medium', what: 'Spotify chạy nền để phát và nhận điều khiển media.', breaks: 'Nhạc tắt; mở lại bằng tay.', how: 'Spotify → Settings → bỏ "Open Spotify automatically".' },
  { re: /skype/i, impact: 'medium', what: 'Skype chạy nền.', breaks: 'Không nhận cuộc gọi Skype.', how: 'Skype → Settings → bỏ "Start Skype on Windows startup".' },
  { re: /adobe|ccx|creative cloud/i, impact: 'medium', what: 'Adobe Creative Cloud launcher + updater.', breaks: 'Không tự cập nhật và không đồng bộ library; app Adobe vẫn mở tay được.', how: 'Creative Cloud → Preferences → tắt "Launch at login".' },
  { re: /update|updater|upgrade/i, impact: 'low', what: 'Trình kiểm tra cập nhật của một ứng dụng.', breaks: 'Ứng dụng chỉ được cập nhật khi bạn tự mở nó.', how: 'Thường tắt trong Settings của chính ứng dụng đó.' },
  { re: /realtek|audio|nahimic|dolby/i, impact: 'medium', what: 'Tiện ích âm thanh của bo mạch chủ hoặc laptop.', breaks: 'Có thể mất hiệu ứng/equalizer; driver âm thanh lõi vẫn chạy.', how: 'Tắt trong app điều khiển âm thanh; giữ driver.' },
  { re: /igfx|intel.*graphics|nvidia|amd/i, impact: 'medium', what: 'Tiện ích điều khiển đồ hoạ, hook phím tắt.', breaks: 'Mất phím tắt và bảng điều khiển; xuất hình và driver vẫn hoạt động.', how: 'Tắt trong app của hãng; không xoá driver.' },
  { re: /security|defender|avast|kaspersky|bitdefender|mcafee|norton/i, impact: 'critical', what: 'Thành phần bảo vệ của antivirus.', breaks: 'Tắt lớp bảo vệ thời gian thực. Không nên đụng vào.', how: 'Không khuyến nghị tắt. Nếu cần hiệu năng, dùng exclusion cho thư mục game thay vì tắt AV.' }
];

function describeStartup(item) {
  const hay = `${item.name} ${item.command}`;
  const hit = STARTUP_KB.find((k) => k.re.test(hay));
  const exe = extractExe(item.command);
  const base = {
    impact: hit ? hit.impact : 'low',
    what: hit ? hit.what : 'Một chương trình được đăng ký chạy cùng Windows hoặc khi đăng nhập.',
    breaks: hit ? hit.breaks : 'Chương trình đó không tự chạy nữa. Bạn vẫn có thể mở nó bằng tay từ Start menu.',
    how: hit ? hit.how : 'Bật lại bằng nút "Bật" trong danh sách này (DEXS giữ bản sao lưu).',
    exe
  };
  if (item.kind === 'service') {
    base.what = 'Dịch vụ Windows của bên thứ ba, khởi động cùng hệ thống ở mức Automatic.';
    base.breaks = 'Chức năng tương ứng của phần mềm đó ngừng hoạt động cho tới khi dịch vụ chạy lại. DEXS chỉ đổi sang Manual, không xoá.';
    base.how = 'Đặt lại Automatic trong tab Dịch vụ hoặc bằng services.msc.';
    base.impact = 'medium';
  }
  if (item.kind === 'task') {
    base.what = 'Tác vụ được lập lịch chạy khi đăng nhập hoặc khi khởi động máy.';
    base.breaks = 'Tác vụ không chạy nữa. Với tác vụ của ứng dụng, chức năng nền của nó (cập nhật, đồng bộ) dừng.';
    base.how = 'Bật lại bằng nút "Bật"; trạng thái gốc được DEXS lưu trong backup.';
    if (!hit) base.impact = 'low';
  }
  return base;
}

function startupId(item) {
  if (item.kind === 'registry') return `reg|${item.key}|${item.name}`;
  if (item.kind === 'folder') return `folder|${item.folder}|${item.file}`;
  if (item.kind === 'task') return `task|${item.location}|${item.name}`;
  return `svc|${item.name}`;
}

async function scanStartup() {
  const [regRaw, folderRaw, taskRaw, svcRaw] = await Promise.all([
    psJson(PS_STARTUP_REG, 45000).catch(() => []),
    psJson(PS_STARTUP_FOLDER, 30000).catch(() => []),
    psJson(PS_STARTUP_TASK, 60000).catch(() => []),
    psJson(PS_STARTUP_SVC, 45000).catch(() => [])
  ]);

  const backup = await readJsonFile(BACKUP_FILE, { items: {} });
  const backed = backup.items || {};
  const disabledIds = new Set(
    Object.values(backed).filter((b) => b.disabled).map((b) => b.id)
  );

  const items = [];
  for (const raw of [...asArray(regRaw), ...asArray(folderRaw), ...asArray(taskRaw), ...asArray(svcRaw)]) {
    if (!raw || !raw.name) continue;
    if (raw.kind === 'service' && SERVICE_DENY.has(String(raw.name).toLowerCase())) continue;
    const id = startupId(raw);
    const info = describeStartup(raw);
    const state = raw.kind === 'task'
      ? (String(raw.state).toLowerCase() === 'disabled' ? 'disabled' : 'enabled')
      : raw.kind === 'service'
        ? (disabledIds.has(id) ? (String(backed[id].mode || '').toLowerCase() === 'manual' ? 'manual' : 'disabled') : 'enabled')
        : (disabledIds.has(id) ? 'disabled' : 'enabled');
    items.push({
      id,
      kind: raw.kind,
      name: raw.name,
      displayName: raw.displayName || raw.name,
      command: raw.command || '',
      location: raw.location || '',
      state,
      impact: info.impact,
      what: info.what,
      breaks: info.breaks,
      how: info.how,
      exe: info.exe
    });
  }
  // Backed-up entries no longer present on disk are still listed, so they can be restored in place.
  for (const [id, b] of Object.entries(backup.items || {})) {
    if (!b || !b.disabled) continue;
    if (items.some((i) => i.id === id)) continue;
    const info = describeStartup({ kind: b.kind, name: b.name, command: b.command || '' });
    items.push({
      id,
      kind: b.kind,
      name: b.name,
      displayName: b.name,
      command: b.command || '',
      location: b.kind === 'registry' ? String(b.key || '').replace(':', '') : (b.folder || b.location || ''),
      state: 'disabled',
      impact: info.impact,
      what: info.what,
      breaks: info.breaks,
      how: info.how,
      exe: info.exe,
      fromBackup: true
    });
  }

  items.sort((a, b) => {
    const rank = { critical: 0, high: 1, medium: 2, low: 3 };
    if (a.state !== b.state) return a.state === 'enabled' ? -1 : 1;
    return (rank[a.impact] ?? 9) - (rank[b.impact] ?? 9) || a.name.localeCompare(b.name);
  });

  return { items, disabledCount: items.filter((i) => i.state !== 'enabled').length };
}

/* ------------------------------------------------------------------ *
 * Startup mutations (backup first, always)
 * ------------------------------------------------------------------ */

const psQuote = (s) => String(s).replace(/'/g, "''");

async function backupStore() {
  const store = await readJsonFile(BACKUP_FILE, { items: {} });
  if (!store.items) store.items = {};
  return store;
}

async function startupAction(id, action) {
  const scan = await scanStartup();
  let item = scan.items.find((i) => i.id === id);
  const store = await backupStore();

  if (!item) {
    const saved = store.items[id];
    if (action === 'enable' && saved) {
      item = {
        id,
        kind: saved.kind,
        name: saved.name,
        command: saved.command,
        location: saved.location,
        folder: saved.folder,
        key: saved.key
      };
    } else {
      throw new Error('Không tìm thấy mục khởi động (có thể đã bị xoá bên ngoài DEXS).');
    }
  }

  if (item.kind === 'registry') {
    const [prefix, key, name] = id.split('|');
    if (action === 'disable' || action === 'delete') {
      const raw = await psJson(`$v = (Get-ItemProperty -Path '${psQuote(key)}' -Name '${psQuote(name)}' -ErrorAction SilentlyContinue).'${psQuote(name)}'; ConvertTo-Json -Compress -InputObject ([string]$v)`, 20000);
      store.items[id] = {
        id, kind: 'registry', name, key, command: String(raw || item.command),
        disabled: true, deleted: action === 'delete',
        at: new Date().toISOString(), folder: null
      };
      await writeJsonFile(BACKUP_FILE, store);
      await ps(`Remove-ItemProperty -Path '${psQuote(key)}' -Name '${psQuote(name)}' -Force -ErrorAction SilentlyContinue; 'ok'`, 20000);
      await appendLog({ action, target: name, kind: 'registry', ok: true });
      return { ok: true, message: `Đã ${action === 'delete' ? 'xoá' : 'tắt'} ${name}. Bản sao lưu nằm trong DEXS.` };
    }
    if (action === 'enable') {
      const b = store.items[id];
      if (!b || !b.command) throw new Error('Không có bản sao lưu cho mục này — không thể bật lại tự động.');
      await ps(`New-Item -Path '${psQuote(key)}' -Force | Out-Null; Set-ItemProperty -Path '${psQuote(key)}' -Name '${psQuote(name)}' -Value '${psQuote(b.command)}' -Type String; 'ok'`, 20000);
      b.disabled = false;
      b.deleted = false;
      await writeJsonFile(BACKUP_FILE, store);
      await appendLog({ action, target: name, kind: 'registry', ok: true });
      return { ok: true, message: `Đã bật lại ${name}.` };
    }
  }

  if (item.kind === 'folder') {
    if (action === 'disable' || action === 'delete') {
      const target = path.join(DISABLED_DIR, `${action === 'delete' ? 'deleted-' : ''}${Date.now()}-${item.name}`);
      const script = `
        $src = '${psQuote(item.command)}'
        $dst = '${psQuote(target)}'
        if (Test-Path -LiteralPath $src) { Move-Item -LiteralPath $src -Destination $dst -Force; 'moved' } else { 'missing' }
      `;
      const res = await ps(script, 20000);
      store.items[id] = {
        id, kind: 'folder', name: item.name, command: item.command,
        disabled: true, deleted: action === 'delete', payload: target,
        at: new Date().toISOString(), folder: item.location
      };
      await writeJsonFile(BACKUP_FILE, store);
      await appendLog({ action, target: item.name, kind: 'folder', ok: res.trim() === 'moved' });
      return { ok: res.trim() === 'moved', message: res.trim() === 'moved' ? `Đã chuyển ${item.name} ra khỏi Startup.` : 'Không tìm thấy file để chuyển.' };
    }
    if (action === 'enable') {
      const b = store.items[id];
      if (!b || !b.payload) throw new Error('Không có bản sao lưu để khôi phục.');
      await ps(`Move-Item -LiteralPath '${psQuote(b.payload)}' -Destination '${psQuote(b.command)}' -Force -ErrorAction SilentlyContinue; 'ok'`, 20000);
      b.disabled = false;
      b.deleted = false;
      await writeJsonFile(BACKUP_FILE, store);
      await appendLog({ action, target: item.name, kind: 'folder', ok: true });
      return { ok: true, message: `Đã khôi phục ${item.name} vào Startup.` };
    }
  }

  if (item.kind === 'task') {
    if (action === 'disable' || action === 'delete') {
      await ps(`
        $t = Get-ScheduledTask -TaskName '${psQuote(item.name)}' -TaskPath '${psQuote(item.location)}' -ErrorAction SilentlyContinue
        if ($t) { Disable-ScheduledTask -TaskName '${psQuote(item.name)}' -TaskPath '${psQuote(item.location)}' | Out-Null; 'ok' } else { 'missing' }
      `, 30000);
      store.items[id] = {
        id, kind: 'task', name: item.name, command: item.command, location: item.location,
        disabled: true, deleted: action === 'delete', at: new Date().toISOString()
      };
      await writeJsonFile(BACKUP_FILE, store);
      await appendLog({ action, target: item.name, kind: 'task', ok: true });
      return { ok: true, message: `Đã tắt tác vụ ${item.name}.` };
    }
    if (action === 'enable') {
      await ps(`Enable-ScheduledTask -TaskName '${psQuote(item.name)}' -TaskPath '${psQuote(item.location)}' -ErrorAction SilentlyContinue | Out-Null; 'ok'`, 30000);
      const b = store.items[id];
      if (b) { b.disabled = false; b.deleted = false; await writeJsonFile(BACKUP_FILE, store); }
      await appendLog({ action, target: item.name, kind: 'task', ok: true });
      return { ok: true, message: `Đã bật lại tác vụ ${item.name}.` };
    }
  }

  if (item.kind === 'service') {
    const mode = action === 'disable' ? 'Disabled' : action === 'enable' ? 'Automatic' : 'Manual';
    const out = await ps(`
      $s = Get-Service -Name '${psQuote(item.name)}' -ErrorAction SilentlyContinue
      if (-not $s) { 'missing'; exit }
      try {
        Set-Service -Name '${psQuote(item.name)}' -StartupType ${mode} -ErrorAction Stop
        if ('${mode}' -eq 'Automatic') { Start-Service -Name '${psQuote(item.name)}' -ErrorAction SilentlyContinue }
        'ok'
      } catch { 'err:' + $_.Exception.Message }
    `, 30000);
    const ok = out.trim().startsWith('ok');
    store.items[id] = {
      id, kind: 'service', name: item.name, command: item.command,
      disabled: mode !== 'Automatic', deleted: false, mode,
      at: new Date().toISOString()
    };
    await writeJsonFile(BACKUP_FILE, store);
    await appendLog({ action, target: item.name, kind: 'service', ok, detail: out.trim() });
    return { ok, message: ok ? `Dịch vụ ${item.name}: ${mode}.` : `Không đổi được ${item.name}: ${out.trim()}` };
  }

  throw new Error('Loại mục không hỗ trợ: ' + item.kind);
}

/* ------------------------------------------------------------------ *
 * Process actions
 * ------------------------------------------------------------------ */

async function killProcesses(pids) {
  const list = (await sampleProcesses(true)).map(classify);
  const byId = new Map(list.map((p) => [p.pid, p]));
  const blocked = [];
  const allowed = [];

  for (const pid of pids) {
    const p = byId.get(pid);
    if (!p) { blocked.push({ pid, reason: 'Tiến trình đã kết thúc.' }); continue; }
    if (p.verdict === 'protected' || p.verdict === 'riot') {
      blocked.push({ pid, name: p.name, reason: p.verdict === 'riot' ? 'Riot/Vanguard được bảo vệ.' : 'Tiến trình lõi của Windows.' });
      continue;
    }
    allowed.push(pid);
  }
  if (!allowed.length) return { ok: false, killed: [], blocked };

  const script = `
    $res = foreach ($id in @(${allowed.join(',')})) {
      try { Stop-Process -Id $id -Force -ErrorAction Stop; [pscustomobject]@{ pid = $id; ok = $true; err = $null } }
      catch { [pscustomobject]@{ pid = $id; ok = $false; err = $_.Exception.Message } }
    }
    ConvertTo-Json -InputObject @($res) -Compress
  `;
  const raw = asArray(await psJson(script, 30000));
  const killed = raw.filter((r) => r.ok).map((r) => ({ pid: r.pid, name: byId.get(r.pid)?.name }));
  const failed = raw.filter((r) => !r.ok);
  await appendLog({ action: 'kill', targets: killed.map((k) => k.name + ':' + k.pid), ok: failed.length === 0, blocked: blocked.length });
  procCache.at = 0;
  return { ok: killed.length > 0, killed, failed, blocked };
}

async function setPriority(pid, level) {
  const allowed = new Set(['Idle', 'BelowNormal', 'Normal', 'AboveNormal', 'High']);
  if (!allowed.has(level)) throw new Error('Mức ưu tiên không hợp lệ.');
  const list = (await sampleProcesses()).map(classify);
  const p = list.find((x) => x.pid === pid);
  if (!p) throw new Error('Không tìm thấy tiến trình.');
  if (p.verdict === 'protected' || p.verdict === 'riot') throw new Error('DEXS không đổi ưu tiên tiến trình lõi hoặc Riot/Vanguard.');
  const out = await ps(`
    try { $p = Get-Process -Id ${Number(pid)} -ErrorAction Stop; $p.PriorityClass = '${level}'; 'ok' }
    catch { 'err:' + $_.Exception.Message }
  `, 20000);
  const ok = out.trim() === 'ok';
  await appendLog({ action: 'priority', target: `${p.name}:${pid}`, detail: level, ok });
  return { ok, message: ok ? `${p.name} → ${level}` : out.trim() };
}

async function trimWorkingSets(pids) {
  const list = (await sampleProcesses()).map(classify);
  const byId = new Map(list.map((p) => [p.pid, p]));
  const targets = pids.filter((id) => {
    const p = byId.get(id);
    return p && p.verdict !== 'protected' && p.verdict !== 'riot';
  });
  if (!targets.length) return { ok: false, message: 'Không có tiến trình hợp lệ để giải phóng.' };
  const script = `
    $sig = '[DllImport("psapi.dll")] public static extern bool EmptyWorkingSet(IntPtr h);'
    $t = Add-Type -MemberDefinition $sig -Name Ws -Namespace Dexs -PassThru
    $freed = 0
    foreach ($id in @(${targets.join(',')})) {
      $p = Get-Process -Id $id -ErrorAction SilentlyContinue
      if (-not $p) { continue }
      $before = $p.WorkingSet64
      $h = $p.Handle
      [void]$t::EmptyWorkingSet($h)
      $p.Refresh()
      $freed += [math]::Max(0, $before - $p.WorkingSet64)
    }
    [math]::Round($freed / 1MB, 1)
  `;
  const freed = Number((await ps(script, 40000)).trim()) || 0;
  await appendLog({ action: 'trim', targets: targets.length, freedMB: freed, ok: true });
  procCache.at = 0;
  return { ok: true, freedMB: freed, count: targets.length, message: `Đã giải phóng ${freed} MB working set từ ${targets.length} tiến trình.` };
}

/* ------------------------------------------------------------------ *
 * Rescan baseline
 * ------------------------------------------------------------------ */

const procKey = (p) => `${p.name}|${(p.path || '').toLowerCase()}`;

async function rescan(baseline) {
  const list = (await sampleProcesses(true)).map(classify);
  const now = new Date().toISOString();

  let snap = await readJsonFile(SNAPSHOT_FILE, null);
  if (!snap || !snap.at || baseline) {
    snap = { at: now, keys: list.map(procKey), names: list.map((p) => p.name) };
    await writeJsonFile(SNAPSHOT_FILE, snap);
    return {
      baselineAt: snap.at,
      freshBaseline: true,
      added: [],
      removed: [],
      current: list.length,
      summary: 'Đã đặt mốc so sánh mới từ trạng thái hiện tại.'
    };
  }

  const baseSet = new Set(snap.keys);
  const nowSet = new Set(list.map(procKey));
  const added = list.filter((p) => !baseSet.has(procKey(p)));
  const removed = snap.keys.filter((k) => !nowSet.has(k)).map((k) => k.split('|')[0]);

  return {
    baselineAt: snap.at,
    freshBaseline: false,
    added,
    removed: [...new Set(removed)],
    current: list.length,
    summary: added.length ? `${added.length} tiến trình mới xuất hiện từ mốc ${new Date(snap.at).toLocaleString('vi-VN')}.` : 'Không có tiến trình mới kể từ mốc.'
  };
}

/* ------------------------------------------------------------------ *
 * Riot mode
 * ------------------------------------------------------------------ */

const RIOT_BACKGROUND = [
  'onedrive', 'phoneexperiencehost', 'yourphone', 'gamebar',
  'gamebarftserver', 'xboxgamebarwidgets', 'gamebarpresencewriter',
  'cortana', 'searchapp', 'skypeapp', 'teams', 'ms-teams', 'spotify',
  'steamwebhelper', 'adobe creative cloud', 'ccxprocess', 'ccleaner',
  'nvidia share'
];

const PS_RIOT = `
$jobs = Get-CimInstance Win32_Service | Where-Object { $_.Name -eq 'vgc' }
$vgcMode = if ($jobs) { [string]$jobs.StartMode } else { 'missing' }
$vgcState = if ($jobs) { [string]$jobs.State } else { 'missing' }
$vgk = Get-Service -Name 'vgk' -ErrorAction SilentlyContinue
$procs = @()
foreach ($n in @('vgc','vgk','vgtray','RiotClientServices','VALORANT','VALORANT-Win64-Shipping')) {
  $p = Get-Process -Name $n -ErrorAction SilentlyContinue
  foreach ($x in $p) { $procs += [pscustomobject]@{ name = $x.ProcessName; pid = $x.Id; memMB = [math]::Round($x.WorkingSet64/1MB,1); prio = [string]$x.PriorityClass } }
}
$game = Get-ChildItem 'D:\\Riot Games' -Recurse -Filter 'VALORANT-Win64-Shipping.exe' -ErrorAction SilentlyContinue | Select-Object -First 1
[pscustomobject]@{
  vgcMode = $vgcMode
  vgcState = $vgcState
  vgkPresent = [bool]$vgk
  vgkState = if ($vgk) { [string]$vgk.Status } else { 'missing' }
  processes = @($procs)
  gameExe = if ($game) { $game.FullName } else { $null }
} | ConvertTo-Json -Compress -Depth 4
`;

async function riotStatus() {
  const status = await psJson(PS_RIOT, 45000);
  return status || { vgcMode: 'missing', vgcState: 'missing', processes: [], gameExe: null };
}

async function riotOptimize(opts = {}) {
  const steps = [];
  const admin = await isAdmin();
  const push = (label, status, detail) => steps.push({ label, status, detail });

  // 1. Vanguard service
  const before = await riotStatus();
  if (before.vgcMode === 'missing') {
    push('Vanguard (vgc)', 'warn', 'Không tìm thấy dịch vụ. Cài Vanguard qua Riot Client trước khi chơi.');
  } else if (!admin) {
    push('Vanguard (vgc)', 'skip', `Hiện tại: ${before.vgcMode}/${before.vgcState}. Cần quyền admin để chỉnh.`);
  } else {
    const out = await ps(`
      try {
        Set-Service -Name 'vgc' -StartupType Automatic -ErrorAction Stop
        if ((Get-Service vgc).Status -ne 'Running') { Start-Service -Name 'vgc' -ErrorAction Stop }
        'ok'
      } catch { 'err:' + $_.Exception.Message }
    `, 30000);
    if (out.trim() === 'ok') {
      const after = await riotStatus();
      // ServiceController.StartType surfaces as "Auto", not "Automatic".
      const modeOk = /^(auto|automatic)$/i.test(String(after.vgcMode || '').trim());
      push('Vanguard (vgc)', modeOk && after.vgcState === 'Running' ? 'ok' : 'warn',
        `StartupType=${after.vgcMode}, State=${after.vgcState}. Không hạ ưu tiên, không kill.`);
    } else {
      push('Vanguard (vgc)', 'warn', out.trim());
    }
  }

  // 2. Game Mode / DVR
  if (admin) {
    const out = await ps(`
      $r = @()
      New-Item -Path 'HKCU:\\Software\\Microsoft\\GameBar' -Force | Out-Null
      Set-ItemProperty -Path 'HKCU:\\Software\\Microsoft\\GameBar' -Name 'AutoGameModeEnabled' -Value 1 -Type DWord
      Set-ItemProperty -Path 'HKCU:\\Software\\Microsoft\\GameBar' -Name 'AllowAutoGameMode' -Value 1 -Type DWord
      New-Item -Path 'HKCU:\\System\\GameConfigStore' -Force | Out-Null
      Set-ItemProperty -Path 'HKCU:\\System\\GameConfigStore' -Name 'GameDVR_Enabled' -Value 0 -Type DWord
      New-Item -Path 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\GameDVR' -Force | Out-Null
      Set-ItemProperty -Path 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\GameDVR' -Name 'AppCaptureEnabled' -Value 0 -Type DWord
      'ok'
    `, 30000);
    push('Game Mode bật / Game DVR tắt', out.trim() === 'ok' ? 'ok' : 'warn', 'Game Mode ưu tiên luồng game; DVR tắt để bớt hook capture.');
  } else {
    push('Game Mode / Game DVR', 'skip', 'Cần quyền admin.');
  }

  // 3. GPU preference + fullscreen optimization for the game exe
  if (before.gameExe) {
    if (admin) {
      const out = await ps(`
        $exe = '${psQuote(before.gameExe)}'
        New-Item -Path 'HKCU:\\Software\\Microsoft\\DirectX\\UserGpuPreferences' -Force | Out-Null
        Set-ItemProperty -Path 'HKCU:\\Software\\Microsoft\\DirectX\\UserGpuPreferences' -Name $exe -Value 'GpuPreference=2;' -Type String
        New-Item -Path 'HKCU:\\Software\\Microsoft\\Windows NT\\CurrentVersion\\AppCompatFlags\\Layers' -Force | Out-Null
        Set-ItemProperty -Path 'HKCU:\\Software\\Microsoft\\Windows NT\\CurrentVersion\\AppCompatFlags\\Layers' -Name $exe -Value '~ DISABLEDXMAXIMIZEDWINDOWEDMODE' -Type String
        'ok'
      `, 30000);
      push('Ưu tiên GPU + tắt tối ưu fullscreen', out.trim() === 'ok' ? 'ok' : 'warn', 'Ép GPU rời/cao và tắt FSO cho VALORANT — giảm input latency.');
    }
    push('Vị trí cài game', /^D:/i.test(before.gameExe) ? 'warn' : 'ok', before.gameExe + ( /^D:/i.test(before.gameExe) ? ' — đang trên HDD. Chuyển sang SSD là cải thiện lớn nhất còn lại.' : ''));
  } else {
    push('Tìm VALORANT', 'warn', 'Không thấy VALORANT-Win64-Shipping.exe trong D:\\Riot Games.');
  }

  // 4. MMCSS + power plan
  if (admin) {
    const out = await ps(`
      $p = 'HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Multimedia\\SystemProfile'
      Set-ItemProperty -Path $p -Name 'SystemResponsiveness' -Value 0 -Type DWord -ErrorAction SilentlyContinue
      $g = Join-Path $p 'Tasks\\Games'
      if (-not (Test-Path $g)) { New-Item -Path $g -Force | Out-Null }
      Set-ItemProperty -Path $g -Name 'GPU Priority' -Value 8 -Type DWord -ErrorAction SilentlyContinue
      Set-ItemProperty -Path $g -Name 'Priority' -Value 6 -Type DWord -ErrorAction SilentlyContinue
      Set-ItemProperty -Path $g -Name 'Scheduling Category' -Value 'High' -Type String -ErrorAction SilentlyContinue
      Set-ItemProperty -Path $g -Name 'SFIO Priority' -Value 'High' -Type String -ErrorAction SilentlyContinue
      'ok'
    `, 30000);
    push('MMCSS cho game', out.trim() === 'ok' ? 'ok' : 'warn', 'SystemResponsiveness=0, Games priority=6, GPU Priority=8.');

    const plan = await ps(`
      $ultimate = 'e9a42b02-d5df-448d-aa00-03f14749eb61'
      $res = powercfg /list | Out-String
      if ($res -notmatch $ultimate) { powercfg -duplicatescheme $ultimate | Out-Null }
      powercfg /setactive $ultimate 2>$null
      if ($LASTEXITCODE -ne 0) { powercfg /setactive SCHEME_MIN 2>$null }
      'ok'
    `, 30000);
    push('Power plan hiệu năng cao', plan.trim() === 'ok' ? 'ok' : 'warn', 'Ép CPU không hạ xung khi chơi.');
  } else {
    push('MMCSS / Power plan', 'skip', 'Cần quyền admin.');
  }

  // 5. Optional: stop curated background list
  let stopped = [];
  if (opts.stopBackground) {
    const list = (await sampleProcesses(true)).map(classify);
    const targets = list.filter((p) => RIOT_BACKGROUND.includes(p.name) && p.verdict === 'safe');
    if (targets.length) {
      const res = await killProcesses(targets.map((p) => p.pid));
      stopped = res.killed;
    }
    push('Dừng tiến trình nền', 'ok', stopped.length ? `Đã dừng: ${stopped.map((s) => s.name).join(', ')}` : 'Không có tiến trình nền nào trong danh sách an toàn đang chạy.');
  }

  await appendLog({ action: 'riot-optimize', ok: true, steps: steps.length });
  return { ok: true, steps, stopped, status: await riotStatus() };
}

/* ------------------------------------------------------------------ *
 * Temp cleanup
 * ------------------------------------------------------------------ */

const PS_CLEAN_PREVIEW = `
$targets = @(
  @{ label = 'Temp nguoi dung'; path = $env:TEMP },
  @{ label = 'Windows Temp'; path = 'C:\\Windows\\Temp' },
  @{ label = 'Thumbnail cache'; path = "$env:LOCALAPPDATA\\Microsoft\\Windows\\Explorer" },
  @{ label = 'INetCache'; path = "$env:LOCALAPPDATA\\Microsoft\\Windows\\INetCache" },
  @{ label = 'Delivery Optimization'; path = 'C:\\Windows\\SoftwareDistribution\\Download' },
  @{ label = 'CrashDumps'; path = "$env:LOCALAPPDATA\\CrashDumps" }
)
$out = @()
foreach ($t in $targets) {
  if (-not $t.path -or -not (Test-Path -LiteralPath $t.path)) { continue }
  $files = Get-ChildItem -LiteralPath $t.path -Recurse -Force -File -ErrorAction SilentlyContinue
  $mb = 0
  foreach ($f in $files) { $mb += $f.Length }
  $out += [pscustomobject]@{ label = $t.label; path = $t.path; mb = [math]::Round($mb / 1MB, 1); count = @($files).Count }
}
ConvertTo-Json -InputObject @($out) -Compress -Depth 3
`;

const PS_CLEAN_RUN = `
$targets = @(
  @{ label = 'Temp nguoi dung'; path = $env:TEMP },
  @{ label = 'Windows Temp'; path = 'C:\\Windows\\Temp' },
  @{ label = 'Thumbnail cache'; path = "$env:LOCALAPPDATA\\Microsoft\\Windows\\Explorer" },
  @{ label = 'INetCache'; path = "$env:LOCALAPPDATA\\Microsoft\\Windows\\INetCache" },
  @{ label = 'Delivery Optimization'; path = 'C:\\Windows\\SoftwareDistribution\\Download' },
  @{ label = 'CrashDumps'; path = "$env:LOCALAPPDATA\\CrashDumps" }
)
$freed = 0; $removed = 0
foreach ($t in $targets) {
  if (-not $t.path -or -not (Test-Path -LiteralPath $t.path)) { continue }
  foreach ($f in Get-ChildItem -LiteralPath $t.path -Recurse -Force -File -ErrorAction SilentlyContinue) {
    $size = $f.Length
    try { Remove-Item -LiteralPath $f.FullName -Force -ErrorAction Stop; $freed += $size; $removed++ } catch { }
  }
}
ipconfig /flushdns | Out-Null
[pscustomobject]@{ freedMB = [math]::Round($freed / 1MB, 1); removed = $removed } | ConvertTo-Json -Compress
`;

/* ------------------------------------------------------------------ *
 * Machine diagnosis
 *
 * One read of the whole box — OS, CPU, RAM layout, disks and their media
 * type, volumes, network, security stack, tuning flags, services, installed
 * software, device errors, pending reboot, privileges, temp weight.
 *
 * Every finding below is derived from what this machine actually reports,
 * so the same build produces a different and correct report on someone
 * else's PC. Nothing is hard-coded to this host.
 * ------------------------------------------------------------------ */

const DIAG_FILE = path.join(DATA_DIR, 'diagnose.json');
const diagCache = { at: 0, data: null, running: null };

const PS_DIAGNOSE = String.raw`
$os  = Get-CimInstance Win32_OperatingSystem
$cs  = Get-CimInstance Win32_ComputerSystem
$cpu = Get-CimInstance Win32_Processor | Select-Object -First 1
$arr = Get-CimInstance Win32_PhysicalMemoryArray | Select-Object -First 1

$installed = ''
if ($os.InstallDate) { $installed = $os.InstallDate.ToString('yyyy-MM-dd') }
$bootIso = ''
if ($os.LastBootUpTime) { $bootIso = $os.LastBootUpTime.ToString('yyyy-MM-ddTHH:mm:ss') }

$sticks = @(Get-CimInstance Win32_PhysicalMemory | ForEach-Object {
  $spd = 0
  if ($_.ConfiguredClockSpeed) { $spd = [int]$_.ConfiguredClockSpeed }
  elseif ($_.Speed) { $spd = [int]$_.Speed }
  [pscustomobject]@{
    capGB = [math]::Round($_.Capacity / 1GB, 0)
    speed = $spd
    slot  = [string]$_.DeviceLocator
    maker = [string]$_.Manufacturer
  }
})
$slotsTotal = 0
if ($arr) { $slotsTotal = [int]$arr.MemoryDevices }

$gpus = @(Get-CimInstance Win32_VideoController | ForEach-Object {
  $dt = ''
  if ($_.DriverDate) { $dt = $_.DriverDate.ToString('yyyy-MM-dd') }
  $vram = 0
  if ($_.AdapterRAM) { $vram = [int]([math]::Round([double]$_.AdapterRAM / 1MB, 0)) }
  [pscustomobject]@{
    name = [string]$_.Name
    driver = [string]$_.DriverVersion
    driverDate = $dt
    vramMB = $vram
    status = [string]$_.Status
    currentHz = [int]$_.CurrentRefreshRate
  }
})

# ---- physical disks + volume -> media map --------------------------------
$diskRaw = @()
try {
  $diskRaw = @(Get-CimInstance -Namespace 'root\Microsoft\Windows\Storage' -ClassName MSFT_PhysicalDisk)
} catch { }

# Storage WMI is missing on some trimmed/older images. Get-PhysicalDisk exposes
# the same DeviceId/MediaType pair, so normalise it into the same shape.
if ($diskRaw.Count -eq 0) {
  try {
    $diskRaw = @(Get-PhysicalDisk | ForEach-Object {
      $bus = 0
      try { $bus = [int]$_.BusType } catch { }
      [pscustomobject]@{
        DeviceId = [string]$_.DeviceID
        FriendlyName = [string]$_.FriendlyName
        MediaType = [int]$_.MediaType
        Size = $_.Size
        BusType = $bus
        HealthStatus = [string]$_.HealthStatus
      }
    })
  } catch { }
}

$mediaName = {
  param($t)
  if ($t -eq 3) { return 'HDD' }
  if ($t -eq 4) { return 'SSD' }
  if ($t -eq 5) { return 'SCM' }
  return 'Unknown'
}

$disks = @($diskRaw | ForEach-Object {
  [pscustomobject]@{
    model = [string]$_.FriendlyName
    media = (& $mediaName $_.MediaType)
    sizeGB = [math]::Round($_.Size / 1GB, 0)
    bus = [int]$_.BusType
    health = [string]$_.HealthStatus
  }
})

$volMedia = @{}
try {
  if ($diskRaw.Count -gt 0) {
    $parts = @(Get-CimInstance -Namespace 'root\Microsoft\Windows\Storage' -ClassName MSFT_Partition | Where-Object { $_.DriveLetter })
    foreach ($p in $parts) {
      $dn = [string]$p.DiskNumber
      $d = $diskRaw | Where-Object { [string]$_.DeviceId -eq $dn } | Select-Object -First 1
      $mt = 'Unknown'
      if ($d) { $mt = (& $mediaName $d.MediaType) }
      # MSFT_Partition.DriveLetter is a bare char ('C'); Win32_LogicalDisk.DeviceID
      # is 'C:'. Key both the same way or the lookup never matches.
      $volMedia[([string]$p.DriveLetter).TrimEnd(':')] = $mt
    }
  }
} catch { }

$vols = @(Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | ForEach-Object {
  $freePct = 0
  if ($_.Size -gt 0) { $freePct = [int]([math]::Round($_.FreeSpace / $_.Size * 100, 0)) }
  $media = ''
  $key = ([string]$_.DeviceID).TrimEnd(':')
  if ($volMedia.ContainsKey($key)) { $media = $volMedia[$key] }
  [pscustomobject]@{
    letter  = [string]$_.DeviceID
    fs      = [string]$_.FileSystem
    totalGB = [math]::Round($_.Size / 1GB, 1)
    freeGB  = [math]::Round($_.FreeSpace / 1GB, 1)
    freePct = $freePct
    media   = $media
    label   = [string]$_.VolumeName
  }
})

# game libraries sitting on a fixed volume — generic names every launcher uses
$gameDirs = @()
foreach ($v in $vols) {
  $root = $v.letter + '\'
  foreach ($sub in @('Riot Games', 'SteamLibrary', 'Epic Games', 'Games', 'Program Files (x86)\Steam\steamapps', 'Program Files\Steam\steamapps')) {
    $p = Join-Path $root $sub
    if (Test-Path -LiteralPath $p) {
      $gameDirs += [pscustomobject]@{ path = $p; volume = $v.letter; media = $v.media }
    }
  }
}

# ---- network -------------------------------------------------------------
$adapters = @(Get-CimInstance Win32_NetworkAdapter -Filter 'NetEnabled=True' | ForEach-Object {
  $spd = 0
  if ($_.Speed) { $spd = [int]([math]::Round($_.Speed / 1000000, 0)) }
  [pscustomobject]@{
    name = [string]$_.Name
    speedMbps = $spd
    type = [string]$_.AdapterType
  }
})

$wifi = [pscustomobject]@{ ssid = ''; signal = -1; rate = 0; channel = 0; radio = '' }
try {
  $w = netsh wlan show interfaces | Out-String
  $m = [regex]::Match($w, '(?m)^\s*SSID\s*:\s*(.+)$')
  if ($m.Success) { $wifi.ssid = $m.Groups[1].Value.Trim() }
  $m = [regex]::Match($w, '(\d{1,3})%')
  if ($m.Success) { $wifi.signal = [int]$m.Groups[1].Value }
  # "(Mbps)" is the same token in every Windows locale; the label in front of
  # it is translated, so read the number after the unit and keep the largest.
  foreach ($mm in [regex]::Matches($w, 'Mbps\)\s*:\s*([\d.]+)')) {
    $v = [double]$mm.Groups[1].Value
    if ($v -gt $wifi.rate) { $wifi.rate = $v }
  }
  $m = [regex]::Match($w, '(?m)^\s*(?:Channel|Kanal|Canal|Kênh|Kenh)\s*:\s*(\d+)')
  if ($m.Success) { $wifi.channel = [int]$m.Groups[1].Value }
} catch { }

# netsh wlan needs elevation + Location services on Windows 11. The connection
# profile still gives the SSID without either, so the report is never blind.
if (-not $wifi.ssid) {
  try {
    $cp = Get-NetConnectionProfile | Where-Object { $_.InterfaceAlias -match 'Wi-?Fi|WLAN|Wireless|Vô tuyến' } | Select-Object -First 1
    if (-not $cp) { $cp = Get-NetConnectionProfile | Select-Object -First 1 }
    if ($cp) { $wifi.ssid = [string]$cp.Name }
  } catch { }
}

# ---- security ------------------------------------------------------------
$av = @()
try {
  $av = @(Get-CimInstance -Namespace 'root\SecurityCenter2' -ClassName AntiVirusProduct -ErrorAction Stop | ForEach-Object {
    [pscustomobject]@{ name = [string]$_.displayName; state = [int]$_.productState }
  })
} catch { }

$defender = [pscustomobject]@{ rtp = $null; sigAge = -1; sigVersion = ''; tamper = $null }
try {
  $d = Get-MpComputerStatus -ErrorAction Stop
  $defender.rtp = [bool]$d.RealTimeProtectionEnabled
  $defender.sigAge = [int]$d.AntivirusSignatureAge
  $defender.sigVersion = [string]$d.AntivirusSignatureVersion
  $defender.tamper = [bool]$d.IsTamperProtected
} catch { }

$fw = @()
try {
  $fw = @(Get-NetFirewallProfile -ErrorAction Stop | ForEach-Object {
    [pscustomobject]@{ name = [string]$_.Name; enabled = [bool]$_.Enabled }
  })
} catch { }

# ---- tuning flags --------------------------------------------------------
function RegVal($path, $name) {
  try { return (Get-ItemProperty -Path $path -Name $name -ErrorAction Stop).$name } catch { return $null }
}

$planGuid = ''
$planName = ''
try {
  $pc = (powercfg /getactivescheme | Out-String)
  $g = [regex]::Match($pc, '([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})')
  if ($g.Success) { $planGuid = $g.Groups[1].Value.ToLower() }
  $n = [regex]::Match($pc, '\(([^)]+)\)')
  if ($n.Success) { $planName = $n.Groups[1].Value }
} catch { }

$tune = [pscustomobject]@{
  powerPlan = $planName
  powerPlanGuid = $planGuid
  gameMode = RegVal 'HKCU:\Software\Microsoft\GameBar' 'AutoGameModeEnabled'
  gameDvr = RegVal 'HKCU:\System\GameConfigStore' 'GameDVR_Enabled'
  hags = RegVal 'HKLM:\SYSTEM\CurrentControlSet\Control\GraphicsDrivers' 'HwSchMode'
  priSep = RegVal 'HKLM:\SYSTEM\CurrentControlSet\Control\PriorityControl' 'Win32PrioritySeparation'
  mmcssGpu = RegVal 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Multimedia\SystemProfile\Tasks\Games' 'GPU Priority'
  mmcssPri = RegVal 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Multimedia\SystemProfile\Tasks\Games' 'Priority'
  mmcssSched = RegVal 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Multimedia\SystemProfile\Tasks\Games' 'Scheduling Category'
  transparency = RegVal 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize' 'EnableTransparency'
  visualFx = RegVal 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\VisualEffects' 'VisualFXSetting'
}

# ---- services worth reporting (generic list, safe to read) --------------
$svcNames = @(
  'SysMain','WSearch','DiagTrack','dmwappushservice','Dosvc','Spooler','WaaSMedicSvc',
  'XblAuthManager','XblGameSave','XboxGipSvc','XboxNetApiSvc','MapsBroker','WMPNetworkSvc',
  'RemoteRegistry','TabletInputService','WerSvc','PcaSvc','TrkWks','seclogon','vgc','vgk',
  'TeamViewer','AnyDesk','SunloginClient','RustDesk','UltraViewService','ScreenConnect',
  'LogMeIn','AweSun','ToDesk_Service'
)
$filter = ($svcNames | ForEach-Object { "Name='" + $_ + "'" }) -join ' OR '
$svcs = @()
try {
  $svcs = @(Get-CimInstance Win32_Service -Filter $filter | ForEach-Object {
    [pscustomobject]@{ name = [string]$_.Name; status = [string]$_.State; start = [string]$_.StartMode }
  })
} catch { }

# ---- installed software (registry, never Win32_Product) -----------------
$appKeys = @(
  'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*',
  'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*',
  'HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*'
)
$rawApps = @()
foreach ($k in $appKeys) {
  $rawApps += @(Get-ItemProperty -Path $k -ErrorAction SilentlyContinue)
}
$apps = @()
$seen = @{}
foreach ($a in $rawApps) {
  if (-not $a.DisplayName) { continue }
  if ($a.SystemComponent -eq 1) { continue }
  if ($a.ParentKeyName) { continue }
  if ([string]$a.ReleaseType -eq 'Update') { continue }
  $nm = [string]$a.DisplayName
  if ($seen.ContainsKey($nm)) { continue }
  $seen[$nm] = $true
  $mb = 0
  if ($a.EstimatedSize) { $mb = [math]::Round([double]$a.EstimatedSize / 1024, 1) }
  $apps += [pscustomobject]@{
    name = $nm
    publisher = [string]$a.Publisher
    version = [string]$a.DisplayVersion
    sizeMB = $mb
    date = [string]$a.InstallDate
    location = [string]$a.InstallLocation
  }
}
$apps = @($apps | Sort-Object sizeMB -Descending)

# ---- device errors -------------------------------------------------------
$pnp = @()
try {
  $pnp = @(Get-CimInstance Win32_PnPEntity | Where-Object { $_.ConfigManagerErrorCode -and $_.ConfigManagerErrorCode -ne 0 } | ForEach-Object {
    [pscustomobject]@{ name = [string]$_.Name; code = [int]$_.ConfigManagerErrorCode; cls = [string]$_.PNPClass }
  })
} catch { }

# ---- scheduled tasks -----------------------------------------------------
$taskCount = 0
$taskOn = 0
try {
  $t = @(Get-ScheduledTask | Where-Object { $_.TaskPath -notlike '\Microsoft\*' })
  $taskCount = $t.Count
  $taskOn = @($t | Where-Object { $_.State -ne 'Disabled' }).Count
} catch { }

# ---- temp weight ---------------------------------------------------------
$tempTargets = @(
  @{ label = 'Temp nguoi dung'; path = $env:TEMP },
  @{ label = 'Windows Temp'; path = 'C:\Windows\Temp' },
  @{ label = 'Thumbnail cache'; path = (Join-Path $env:LOCALAPPDATA 'Microsoft\Windows\Explorer') },
  @{ label = 'INetCache'; path = (Join-Path $env:LOCALAPPDATA 'Microsoft\Windows\INetCache') },
  @{ label = 'Delivery Optimization'; path = 'C:\Windows\SoftwareDistribution\Download' },
  @{ label = 'CrashDumps'; path = (Join-Path $env:LOCALAPPDATA 'CrashDumps') }
)
$temp = @()
$tempTotal = 0
foreach ($t in $tempTargets) {
  if (-not $t.path -or -not (Test-Path -LiteralPath $t.path)) { continue }
  $sum = 0
  $cnt = 0
  foreach ($f in (Get-ChildItem -LiteralPath $t.path -Recurse -Force -File -ErrorAction SilentlyContinue)) {
    $sum += $f.Length
    $cnt++
  }
  $mb = [math]::Round($sum / 1MB, 1)
  $tempTotal += $mb
  $temp += [pscustomobject]@{ label = $t.label; mb = $mb; count = $cnt }
}

# ---- pending reboot ------------------------------------------------------
$pending = [pscustomobject]@{
  cbs = [bool](Test-Path 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Component Based Servicing\RebootPending')
  wu = [bool](Test-Path 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\WindowsUpdate\Auto Update\RebootRequired')
  rename = $false
}
try {
  $pfr = (Get-ItemProperty -Path 'HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager' -Name PendingFileRenameOperations -ErrorAction Stop).PendingFileRenameOperations
  if ($pfr) { $pending.rename = $true }
} catch { }

# ---- pagefile / battery / privileges ------------------------------------
$pagefile = [pscustomobject]@{ sizeMB = 0; usageMB = 0; path = '' }
try {
  $pf = Get-CimInstance Win32_PageFileUsage | Select-Object -First 1
  if ($pf) {
    $pagefile.sizeMB = [int]$pf.AllocatedBaseSize
    $pagefile.usageMB = [int]$pf.CurrentUsage
    $pagefile.path = [string]$pf.Name
  }
} catch { }

$battery = $null
try {
  $b = Get-CimInstance Win32_Battery | Select-Object -First 1
  if ($b) {
    $battery = [pscustomobject]@{ status = [int]$b.BatteryStatus; charge = [int]$b.EstimatedChargeRemaining }
  }
} catch { }

$priv = [pscustomobject]@{ admin = $false; integrity = 'Unknown'; elevated = $false }
try {
  $idn = [Security.Principal.WindowsIdentity]::GetCurrent()
  $pri = [Security.Principal.WindowsPrincipal]::new($idn)
  $priv.admin = $pri.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
  $grp = whoami /groups | Out-String
  if ($grp -match 'S-1-16-16384') { $priv.integrity = 'System' }
  elseif ($grp -match 'S-1-16-12288') { $priv.integrity = 'High' }
  elseif ($grp -match 'S-1-16-8192') { $priv.integrity = 'Medium' }
  $priv.elevated = $priv.admin
} catch { }

$vmName = ''
if ([string]$cs.Model -match 'VirtualBox|VMware|Virtual Machine|KVM|QEMU|Parallels|Hyper-V') { $vmName = [string]$cs.Model }

$out = [pscustomobject]@{
  os = [pscustomobject]@{
    caption = [string]$os.Caption
    build = [string]$os.BuildNumber
    version = [string]$os.Version
    arch = [string]$os.OSArchitecture
    installed = $installed
    boot = $bootIso
    uptimeH = [math]::Round(((Get-Date) - $os.LastBootUpTime).TotalHours, 1)
    host = [string]$cs.Name
    user = [string]$env:USERNAME
    model = [string]$cs.Model
    manufacturer = [string]$cs.Manufacturer
    ramGB = [math]::Round($cs.TotalPhysicalMemory / 1GB, 1)
    sysDrive = [string]$env:SystemDrive
    vm = $vmName
  }
  cpu = [pscustomobject]@{
    name = ([string]$cpu.Name -replace '\s+', ' ').Trim()
    cores = [int]$cpu.NumberOfCores
    threads = [int]$cpu.NumberOfLogicalProcessors
    maxClock = [int]$cpu.MaxClockSpeed
    socket = [string]$cpu.SocketDesignation
  }
  ram = [pscustomobject]@{
    totalGB = [math]::Round($cs.TotalPhysicalMemory / 1GB, 1)
    sticks = $sticks
    slotsTotal = $slotsTotal
    slotsUsed = @($sticks).Count
  }
  gpus = $gpus
  disks = $disks
  volumes = $vols
  gameDirs = $gameDirs
  adapters = $adapters
  wifi = $wifi
  av = $av
  defender = $defender
  firewall = $fw
  tuning = $tune
  services = $svcs
  apps = $apps
  pnp = $pnp
  tasks = [pscustomobject]@{ total = $taskCount; enabled = $taskOn }
  temp = $temp
  tempTotalMB = [math]::Round($tempTotal, 1)
  pending = $pending
  pagefile = $pagefile
  battery = $battery
  priv = $priv
}
$out | ConvertTo-Json -Depth 8 -Compress
`;

async function diagnoseCached() {
  if (diagCache.data) return diagCache.data;
  const saved = await readJsonFile(DIAG_FILE, null);
  if (saved && saved.at) {
    diagCache.data = saved;
    diagCache.at = Date.parse(saved.at) || 0;
  }
  return diagCache.data;
}

const HDD_GAME_EXTS = /(Riot Games|SteamLibrary|Epic Games|steamapps)/i;

function buildFindings(raw, state) {
  const F = [];
  const push = (f) => F.push(f);
  const procs = (state && state.processes) || [];
  const startup = (state && state.startupItems) || [];
  const vols = raw.volumes || [];
  const gpus = raw.gpus || [];
  const tune = raw.tuning || {};
  const priv = raw.priv || {};
  const def = raw.defender || {};
  const osInfo = raw.os || {};
  const svcs = raw.services || [];
  const svc = (n) => svcs.find((s) => String(s.name).toLowerCase() === n.toLowerCase()) || null;
  const isRunning = (n) => {
    const s = svc(n);
    return !!s && String(s.status).toLowerCase() === 'running';
  };
  const num = (v) => (v === null || v === undefined || v === '' ? null : Number(v));
  const gb = (v) => (Math.round((v || 0) * 10) / 10).toLocaleString('vi-VN');
  const sysLetter = String(osInfo.sysDrive || 'C:').replace(':', '');
  const sysVol = vols.find((v) => v.letter === osInfo.sysDrive) || vols[0] || null;

  /* — quyền hạn — */
  if (!priv.admin) {
    push({
      id: 'admin',
      sev: 'warn',
      title: 'DEXS đang chạy ở quyền người dùng',
      detail: 'Chưa có quyền quản trị nên các bước ghi vào HKLM hoặc đổi dịch vụ bị bỏ qua: Vanguard (vgc), power plan, MMCSS, Game Mode/DVR, dọn Windows\\Temp, tắt dịch vụ. Phần đọc, phân loại và đề xuất vẫn đầy đủ.',
      affects: 'Chỉ ảnh hưởng các bước cần quyền hệ thống. Dữ liệu cá nhân và ổ đĩa không bị chạm tới.',
      gain: 'Mở khoá toàn bộ bước tối ưu hệ thống bằng một hộp thoại UAC.',
      risk: 'Bạn sẽ thấy hộp thoại UAC của Windows. Chọn No thì mọi thứ giữ nguyên, không mất gì.',
      action: { kind: 'elevate', label: 'Xin quyền quản trị', auto: false }
    });
  }

  /* — RAM — */
  const ramPct = Number(state && state.ramUsedPct) || 0;
  const ramTotal = Number(raw.ram && raw.ram.totalGB) || 0;
  const freeGB = Number(state && state.ramFreeGB) || 0;
  if (ramPct >= 88) {
    push({
      id: 'ram-pressure',
      sev: 'critical',
      title: `RAM đang cạn: ${ramPct}% đã dùng`,
      detail: `Máy còn ${gb(freeGB)} GB trống trên ${gb(ramTotal)} GB. Windows phải đẩy bộ nhớ ra pagefile trên đĩa, mỗi lần chuyển trang là một cú giật khung hình.`,
      affects: 'Toàn máy, đặc biệt game đang chạy cùng trình duyệt.',
      gain: 'Đóng bớt tiến trình nặng sẽ hạ ngay mức dùng RAM và hết swap.',
      risk: 'Đóng ứng dụng đang mở có thể mất dữ liệu chưa lưu.',
      action: { kind: 'view', view: 'processes', label: 'Mở Tiến trình', auto: false }
    });
  } else if (ramPct >= 74) {
    push({
      id: 'ram-warm',
      sev: 'warn',
      title: `RAM ở mức cao: ${ramPct}%`,
      detail: `Còn ${gb(freeGB)} GB trống trên ${gb(ramTotal)} GB. Chưa swap nhưng biên an toàn mỏng — vào trận là vượt ngưỡng.`,
      affects: 'Game và trình duyệt chạy song song.',
      gain: 'Giải phóng 0,8–2 GB trước khi vào trận là đủ để giữ mức dưới 80%.',
      risk: 'Không có nếu chỉ đóng ứng dụng nền.',
      action: { kind: 'view', view: 'processes', label: 'Mở Tiến trình', auto: false }
    });
  }

  if (ramTotal > 0 && ramTotal <= 8) {
    push({
      id: 'ram-small',
      sev: 'warn',
      title: `Chỉ có ${gb(ramTotal)} GB RAM`,
      detail: 'Windows 11 giữ khoảng 3,5–4,5 GB cho chính nó. Phần còn lại không đủ cho game hiện đại cộng trình duyệt.',
      affects: 'Toàn hệ thống — đây là giới hạn phần cứng, không phải cấu hình sai.',
      gain: 'Tắt bớt ứng dụng nền và đặt pagefile trên SSD là cách duy nhất giảm swap.',
      risk: 'Không có. Đây là khuyến nghị cấu hình, DEXS không tự đổi gì.',
      action: { kind: 'manual', label: 'Cách giảm tải', steps: [
        'Mở Tiến trình, đóng các nhóm An toàn (Wallpaper Engine, launcher, updater).',
        'Giữ pagefile trên SSD, không chuyển sang HDD.',
        'Nếu nâng cấp được: thêm thanh RAM cùng bus với thanh đang có.'
      ] }
    });
  }

  /* — Chrome / trình duyệt — */
  const chrome = procs.filter((p) => p.name === 'chrome' || p.name === 'msedge');
  const chromeMB = chrome.reduce((s, p) => s + (p.memMB || 0), 0);
  if (chrome.length >= 14 || chromeMB > 1400) {
    push({
      id: 'browser-heavy',
      sev: 'warn',
      title: `Trình duyệt đang giữ ${gb(chromeMB / 1024)} GB qua ${chrome.length} tiến trình`,
      detail: 'Mỗi tab là một tiến trình renderer riêng. Chromium không trả RAM lại cho hệ thống cho tới khi tiến trình đó chết.',
      affects: 'RAM và CPU nền — tác động trực tiếp tới khung hình khi chơi.',
      gain: 'Đóng cửa sổ trình duyệt trước khi vào game giải phóng phần lớn số RAM này.',
      risk: 'Mất các tab đang mở. Nếu cửa sổ DEXS đang chạy bằng Chrome thì chính nó cũng đóng — server vẫn sống, mở lại bằng Start.bat.',
      action: { kind: 'view', view: 'processes', label: 'Mở Tiến trình', auto: false }
    });
  }

  /* — tiến trình nền xếp nhóm an toàn — */
  const safe = procs.filter((p) => p.verdict === 'safe');
  const safeMB = safe.reduce((s, p) => s + (p.memMB || 0), 0);
  if (safeMB > 500) {
    push({
      id: 'background-load',
      sev: safeMB > 1200 ? 'warn' : 'info',
      title: `${safe.length} ứng dụng nền chiếm ${gb(safeMB)} MB`,
      detail: `Nặng nhất: ${safe.slice(0, 3).map((p) => p.name + ' ' + Math.round(p.memMB) + ' MB').join(', ')}. Đây là các mục DEXS đã phân loại là tắt được mà không hỏng hệ thống.`,
      affects: 'Chỉ những ứng dụng đó. Không ảnh hưởng driver hay dịch vụ Windows.',
      gain: `Giải phóng tới ${gb(safeMB)} MB ngay lập tức.`,
      risk: 'Mỗi ứng dụng mất chức năng nền riêng (hình nền động, cập nhật, thông báo). Xem cột "Nếu tắt" trước khi bấm.',
      action: { kind: 'view', view: 'processes', label: 'Xem danh sách', auto: false }
    });
  }

  /* — startup — */
  const startOn = startup.filter((i) => i.state === 'enabled');
  const startHigh = startOn.filter((i) => i.impact === 'high');
  if (startOn.length > 9) {
    push({
      id: 'startup-count',
      sev: startOn.length > 16 ? 'warn' : 'info',
      title: `${startOn.length} mục tự khởi động cùng Windows`,
      detail: `Trong đó ${startHigh.length} mục ảnh hưởng cao. Mỗi mục là một tiến trình giữ RAM và gọi đĩa ngay sau khi đăng nhập.`,
      affects: 'Thời gian khởi động và RAM nền của toàn máy.',
      gain: 'Tắt các mục không dùng giúp đăng nhập nhanh hơn và giải phóng RAM thường trực.',
      risk: 'Tắt nhầm mục của driver hoặc Vanguard có thể làm hỏng chức năng. Danh sách này đã loại Defender và dịch vụ lõi; mỗi mục đều có nút khôi phục.',
      action: { kind: 'view', view: 'startup', label: 'Mở Khởi động', auto: false }
    });
  }

  /* — ổ đĩa — */
  for (const v of vols) {
    if (v.freePct <= 8) {
      push({
        id: 'disk-full-' + v.letter,
        sev: v.letter === osInfo.sysDrive ? 'critical' : 'warn',
        title: `Ổ ${v.letter} chỉ còn ${v.freePct}% trống`,
        detail: `Còn ${gb(v.freeGB)} GB trên ${gb(v.totalGB)} GB. Windows cần chỗ cho pagefile, cập nhật và cache; dưới 10% là bắt đầu chậm rõ.`,
        affects: v.letter === osInfo.sysDrive ? 'Ổ hệ thống — pagefile và Windows Update.' : 'Ổ dữ liệu và game cài trên đó.',
        gain: 'Dọn tệp tạm và ứng dụng không dùng để lấy lại dung lượng.',
        risk: 'Không có nếu chỉ xoá tệp tạm. DEXS không đụng vào Tài liệu, Downloads hay Recycle Bin.',
        action: { kind: 'view', view: 'clean', label: 'Mở Dọn tệp', auto: false }
      });
    } else if (v.freePct <= 15 && v.letter === osInfo.sysDrive) {
      push({
        id: 'disk-tight-' + v.letter,
        sev: 'info',
        title: `Ổ hệ thống còn ${v.freePct}% trống`,
        detail: `Còn ${gb(v.freeGB)} GB. Chưa nguy hiểm nhưng Windows Update lớn có thể không cài được.`,
        affects: 'Cập nhật Windows và pagefile.',
        gain: 'Dọn tệp tạm thường lấy lại được vài GB.',
        risk: 'Không có.',
        action: { kind: 'view', view: 'clean', label: 'Mở Dọn tệp', auto: false }
      });
    }
  }

  /* — game trên HDD — */
  const hddGames = (raw.gameDirs || []).filter((g) => g.media === 'HDD' && HDD_GAME_EXTS.test(g.path));
  for (const g of hddGames) {
    push({
      id: 'game-hdd-' + g.path,
      sev: 'critical',
      title: `Thư viện game nằm trên HDD: ${g.path}`,
      detail: 'Đĩa cơ đọc ngẫu nhiên chậm hơn SSD hàng chục lần. Game engine phải stream texture và map mỗi khi chuyển khu vực, gây stutter đúng lúc giao tranh.',
      affects: 'Mọi game cài trong thư viện này — không phải lỗi cấu hình Windows.',
      gain: 'Chuyển thư viện sang SSD là cải thiện lớn nhất còn lại, thường hết hẳn stutter khi vào trận.',
      risk: 'Chuyển thư viện cần dung lượng trống trên SSD bằng đúng thư mục game. Làm sai thứ tự có thể phải tải lại game.',
      action: { kind: 'manual', label: 'Cách chuyển', steps: [
        `Kiểm tra dung lượng trống trên ổ SSD: cần ít nhất bằng dung lượng thư mục game.`,
        g.path.match(/Riot Games/i)
          ? 'Với Riot: gỡ VALORANT rồi cài lại, chọn thư mục trên SSD. Riot không có tính năng move thư viện.'
          : 'Với Steam: Settings → Storage → chọn ổ SSD → Move install folder. Với Epic: chuột phải game → Move.',
        'Giữ nguyên thư mục cũ cho tới khi game chạy được từ ổ mới, rồi mới xoá.'
      ] }
    });
  }

  /* — Vanguard — */
  const vgc = svc('vgc');
  const riotDir = (raw.gameDirs || []).some((g) => /Riot Games/i.test(g.path)) || procs.some((p) => /riot|valorant/i.test(p.name));
  if (vgc && (String(vgc.start).toLowerCase() !== 'auto' || String(vgc.status).toLowerCase() !== 'running')) {
    push({
      id: 'vanguard',
      sev: 'critical',
      title: 'Vanguard đang tắt — VALORANT sẽ không vào được',
      detail: `Dịch vụ vgc đang ${vgc.start} / ${vgc.status}. Vanguard là driver chống gian lận ở mức kernel; game từ chối khởi động khi nó không chạy.`,
      affects: 'Chỉ VALORANT và các game Riot. Không ảnh hưởng phần còn lại của Windows.',
      gain: 'Đưa vgc về Automatic + Running là vào game được ngay.',
      risk: 'Không có. Đây là khôi phục trạng thái mặc định, không phải tắt bảo vệ.',
      action: { kind: 'api', method: 'POST', path: '/api/riot/optimize', body: { stopBackground: false }, label: 'Bật lại Vanguard', auto: true }
    });
  } else if (vgc && riotDir) {
    push({
      id: 'vanguard-ok',
      sev: 'ok',
      title: 'Vanguard đang chạy đúng',
      detail: `vgc ${vgc.start} / ${vgc.status}. DEXS không bao giờ tắt hay hạ ưu tiên vgc, vgk, vgtray.`,
      affects: '—',
      gain: '—',
      risk: '—',
      action: null
    });
  } else if (riotDir && !vgc) {
    push({
      id: 'vanguard-missing',
      sev: 'warn',
      title: 'Có thư mục Riot nhưng không thấy dịch vụ vgc',
      detail: 'Vanguard chưa được cài hoặc đã bị gỡ. VALORANT sẽ yêu cầu cài lại Vanguard khi khởi động.',
      affects: 'Chỉ game Riot.',
      gain: 'Mở Riot Client một lần để nó cài lại Vanguard.',
      risk: 'Không có.',
      action: { kind: 'view', view: 'riot', label: 'Mở Riot Mode', auto: false }
    });
  }

  /* — tuning game — */
  const gm = num(tune.gameMode);
  if (gm === 0) {
    push({
      id: 'game-mode',
      sev: 'warn',
      title: 'Game Mode của Windows đang tắt',
      detail: 'Game Mode giữ CPU cho tiến trình đang chơi và chặn Windows Update chạy nền đúng lúc.',
      affects: 'Mọi game, không riêng Riot.',
      gain: 'Bật lại giảm cạnh tranh CPU khi chơi cửa sổ hoặc alt-tab.',
      risk: 'Không có.',
      action: { kind: 'api', method: 'POST', path: '/api/riot/optimize', body: { stopBackground: false }, label: 'Bật Game Mode', auto: true }
    });
  }
  const dvr = num(tune.gameDvr);
  if (dvr === 1) {
    push({
      id: 'game-dvr',
      sev: 'warn',
      title: 'Game DVR đang ghi nền',
      detail: 'Tính năng ghi lại khoảnh khắc game liên tục mã hoá video trong bộ nhớ đệm, ăn GPU và RAM.',
      affects: 'Hiệu năng trong game; ổ đĩa khi nó ghi ra.',
      gain: 'Tắt đi giảm tải GPU đáng kể trên card yếu.',
      risk: 'Mất tính năng quay lại clip tự động của Xbox Game Bar.',
      action: { kind: 'api', method: 'POST', path: '/api/riot/optimize', body: { stopBackground: false }, label: 'Tắt Game DVR', auto: true }
    });
  }
  const mmGpu = num(tune.mmcssGpu);
  if (mmGpu !== null && mmGpu !== 8) {
    push({
      id: 'mmcss',
      sev: 'info',
      title: 'MMCSS chưa ưu tiên GPU cho game',
      detail: `GPU Priority đang là ${mmGpu}, giá trị game cần là 8. Đây là hàng đợi của bộ lập lịch đa phương tiện, không phải driver.`,
      affects: 'Độ ổn định khung hình khi CPU bị tải.',
      gain: 'Đặt đúng giá trị giúp game giữ hàng đợi ưu tiên khi có tiến trình nền.',
      risk: 'Không có. Có thể hoàn tác bằng cách đặt lại giá trị cũ.',
      action: { kind: 'api', method: 'POST', path: '/api/riot/optimize', body: { stopBackground: false }, label: 'Đặt MMCSS', auto: true }
    });
  }
  const plan = String(tune.powerPlanGuid || '').toLowerCase();
  const HIGH = '8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c';
  const ULT = 'e9a42b02-d5df-448d-aa00-03f14749eb61';
  if (plan && plan !== HIGH && plan !== ULT) {
    push({
      id: 'power-plan',
      sev: 'info',
      title: `Power plan đang là "${tune.powerPlan || 'không rõ'}"`,
      detail: 'Plan cân bằng hạ xung CPU và bật park core để tiết kiệm điện, đúng cho laptop nhưng sai khi chơi game.',
      affects: 'Toàn bộ CPU — xung và độ trễ phản hồi.',
      gain: 'High performance giữ xung cao và tắt core parking.',
      risk: 'Tăng điện năng tiêu thụ và nhiệt độ. Với máy để bàn 180 W thì không đáng kể.',
      action: { kind: 'api', method: 'POST', path: '/api/riot/optimize', body: { stopBackground: false }, label: 'Đặt High performance', auto: true }
    });
  }

  /* — tệp tạm — */
  const tempMB = Number(raw.tempTotalMB) || 0;
  if (tempMB >= 400) {
    push({
      id: 'temp-junk',
      sev: tempMB >= 1500 ? 'warn' : 'info',
      title: `${gb(tempMB)} MB tệp tạm có thể xoá`,
      detail: (raw.temp || []).map((t) => `${t.label} ${Math.round(t.mb)} MB`).join(' · '),
      affects: 'Chỉ các thư mục cache và temp. Không đụng Tài liệu, Downloads, Recycle Bin hay dữ liệu game.',
      gain: `Giải phóng khoảng ${gb(tempMB)} MB dung lượng ổ.`,
      risk: 'Ứng dụng đang mở có thể mất cache và tải lại lần đầu chậm hơn. Không mất dữ liệu người dùng.',
      action: { kind: 'api', method: 'POST', path: '/api/clean/run', body: {}, label: 'Dọn ngay', auto: true }
    });
  }

  /* — thiết bị lỗi — */
  const pnp = raw.pnp || [];
  if (pnp.length) {
    push({
      id: 'pnp-errors',
      sev: 'warn',
      title: `${pnp.length} thiết bị đang báo lỗi driver`,
      detail: pnp.slice(0, 4).map((p) => `${p.name} (mã ${p.code})`).join(' · '),
      affects: 'Thiết bị đó và mọi tính năng phụ thuộc nó. Driver lỗi đôi khi kéo theo DPC latency.',
      gain: 'Cài đúng driver từ trang hãng sẽ hết lỗi và có thể hết cả micro-stutter.',
      risk: 'Tự cài driver sai phiên bản có thể làm mất âm thanh hoặc mạng. Nên dùng đúng model.',
      action: { kind: 'manual', label: 'Xem cách xử lý', steps: [
        'Mở Device Manager (Win+X → Device Manager).',
        'Thiết bị có dấu chấm than vàng chính là mục cần xử lý.',
        'Chuột phải → Update driver → Search automatically; nếu không được thì tải từ trang chủ hãng.',
        'Khởi động lại sau khi cài.'
      ] }
    });
  }

  /* — chờ khởi động lại — */
  const pend = raw.pending || {};
  if (pend.cbs || pend.wu || pend.rename) {
    push({
      id: 'pending-reboot',
      sev: 'warn',
      title: 'Windows đang chờ khởi động lại',
      detail: [
        pend.cbs ? 'thành phần hệ thống (CBS)' : '',
        pend.wu ? 'Windows Update' : '',
        pend.rename ? 'thay thế tệp đang chờ' : ''
      ].filter(Boolean).join(' · ') + ' chưa hoàn tất. Driver và bản vá chỉ có hiệu lực sau khi khởi động lại.',
      affects: 'Toàn hệ thống — một phần thay đổi chưa được áp dụng.',
      gain: 'Khởi động lại là bước cuối để các thay đổi có hiệu lực.',
      risk: 'Khởi động lại sẽ đóng mọi ứng dụng đang mở. Lưu việc trước.',
      action: { kind: 'manual', label: 'Khi nào nên khởi động lại', steps: [
        'Lưu toàn bộ việc đang làm.',
        'Đóng các ứng dụng nền nặng trước khi khởi động lại để Windows ghi cấu hình sạch.',
        'Khởi động lại, không dùng Shutdown — Fast Startup có thể không áp dụng hết thay đổi.'
      ] }
    });
  }

  /* — uptime — */
  const upH = Number(osInfo.uptimeH) || 0;
  if (upH >= 168) {
    push({
      id: 'uptime',
      sev: 'info',
      title: `Máy đã chạy liên tục ${Math.floor(upH / 24)} ngày`,
      detail: 'Bộ nhớ kernel và handle không được trả hết theo thời gian; đây là lý do máy chậm dần mà không rõ nguyên nhân.',
      affects: 'Toàn hệ thống.',
      gain: 'Khởi động lại giải phóng bộ nhớ kernel và reset driver.',
      risk: 'Không có, chỉ cần lưu việc đang làm.',
      action: { kind: 'manual', label: 'Chi tiết', steps: ['Khởi động lại khi rảnh. Sau đó đo lại RAM nền để so sánh.'] }
    });
  }

  /* — driver đồ hoạ — */
  const gpuOld = gpus.filter((g) => {
    if (!g.driverDate) return false;
    const age = (Date.now() - Date.parse(g.driverDate)) / 86400000;
    return age > 540;
  });
  for (const g of gpuOld) {
    push({
      id: 'gpu-driver-' + g.name,
      sev: 'warn',
      title: `Driver ${g.name} đã cũ`,
      detail: `Bản ${g.driver || '?'} phát hành ${g.driverDate}. Driver mới sửa lỗi khung hình và tương thích game mới.`,
      affects: 'Đồ hoạ và mọi game dùng GPU này.',
      gain: 'Driver mới thường cải thiện 5–15% khung hình ở game mới ra.',
      risk: 'Cài driver sai model có thể mất hình. Dùng đúng tên card và chọn cài sạch (tuỳ chọn Clean Install).',
      action: { kind: 'manual', label: 'Cách cập nhật', steps: [
        `Card: ${g.name}. Vào trang chủ NVIDIA / AMD / Intel, chọn đúng dòng card.`,
        'Tải bản mới nhất cho Windows 11 64-bit.',
        'Khi cài, chọn Custom → Clean install để xoá cấu hình cũ.',
        'Khởi động lại, sau đó mở lại DEXS để kiểm tra ngày driver.'
      ] }
    });
  }

  /* — Windows cũ — */
  const build = Number(osInfo.build) || 0;
  if (build && build < 22000) {
    push({
      id: 'win-old',
      sev: 'warn',
      title: `Windows build ${osInfo.build} đã hết hỗ trợ`,
      detail: 'Windows 10 ngừng nhận bản vá từ tháng 10/2025. Driver mới và game mới dần bỏ hỗ trợ.',
      affects: 'Bảo mật và tương thích toàn máy.',
      gain: 'Lên Windows 11 (nếu phần cứng đủ) giữ được driver và bản vá.',
      risk: 'Nâng cấp hệ điều hành là thay đổi lớn; sao lưu dữ liệu trước.',
      action: { kind: 'manual', label: 'Kiểm tra', steps: ['Mở Settings → Windows Update → Check for updates.', 'Chạy PC Health Check để xem máy có đủ điều kiện lên Windows 11.'] }
    });
  }

  /* — phần mềm điều khiển từ xa — */
  const remoteNames = ['TeamViewer', 'AnyDesk', 'SunloginClient', 'RustDesk', 'UltraViewService', 'ScreenConnect', 'LogMeIn', 'AweSun', 'ToDesk_Service'];
  const remoteOn = svcs.filter((s) => remoteNames.includes(s.name) && String(s.status).toLowerCase() === 'running');
  if (remoteOn.length) {
    push({
      id: 'remote-access',
      sev: 'warn',
      title: `Phần mềm điều khiển từ xa đang chạy: ${remoteOn.map((s) => s.name).join(', ')}`,
      detail: 'Dịch vụ này cho phép máy khác điều khiển máy bạn nếu biết mã truy cập. Chạy thường trực nghĩa là cửa đó luôn mở.',
      affects: 'Bảo mật toàn máy. Không ảnh hưởng hiệu năng đáng kể.',
      gain: 'Tắt khi không dùng là đóng một đường vào không cần thiết.',
      risk: 'Nếu đang được hỗ trợ từ xa, tắt sẽ ngắt phiên đó. Chỉ tắt khi bạn không cần hỗ trợ.',
      action: { kind: 'view', view: 'startup', label: 'Tắt trong Khởi động', auto: false }
    });
  }

  /* — Defender — */
  const avThird = (raw.av || []).filter((a) => !/windows defender|microsoft defender/i.test(a.name));
  if (def.rtp === false && !avThird.length) {
    push({
      id: 'defender-off',
      sev: 'critical',
      title: 'Không có bảo vệ thời gian thực nào đang bật',
      detail: 'Defender tắt và không có phần mềm diệt virus bên thứ ba. Máy đang mở hoàn toàn với mã độc tải về.',
      affects: 'Bảo mật toàn máy.',
      gain: 'Bật lại bảo vệ thời gian thực.',
      risk: 'Defender quét nền có thể chậm vài % khi copy nhiều tệp. Đây là đánh đổi bảo mật, không phải hiệu năng.',
      action: { kind: 'manual', label: 'Cách bật lại', steps: ['Windows Security → Virus & threat protection → Manage settings → bật Real-time protection.', 'Nếu bị chặn bởi phần mềm khác, gỡ phần mềm đó trước.'] }
    });
  } else if (def.rtp === false && avThird.length) {
    push({
      id: 'defender-yield',
      sev: 'info',
      title: `Defender nhường cho ${avThird[0].name}`,
      detail: 'Defender tự tắt khi có phần mềm diệt virus khác đăng ký. Đây là hành vi đúng, không phải lỗi.',
      affects: '—',
      gain: '—',
      risk: 'Chỉ cần chắc phần mềm kia còn hạn và đang cập nhật.',
      action: null
    });
  } else if (Number(def.sigAge) > 7) {
    push({
      id: 'defender-stale',
      sev: 'info',
      title: `Mẫu virus đã ${def.sigAge} ngày không cập nhật`,
      detail: 'Defender không nhận diện được mẫu mới nếu cơ sở dữ liệu quá cũ.',
      affects: 'Bảo mật.',
      gain: 'Cập nhật mẫu là đủ.',
      risk: 'Không có.',
      action: { kind: 'manual', label: 'Cách cập nhật', steps: ['Windows Security → Virus & threat protection → Check for updates.'] }
    });
  }

  /* — dịch vụ nền — */
  if (isRunning('DiagTrack')) {
    push({
      id: 'diagtrack',
      sev: 'info',
      title: 'Telemetry của Windows đang chạy (DiagTrack)',
      detail: 'Dịch vụ gửi dữ liệu chẩn đoán về Microsoft và ghi đĩa định kỳ.',
      affects: 'Chỉ dữ liệu telemetry và một ít I/O nền.',
      gain: 'Tắt giảm I/O nền; lợi ích hiệu năng nhỏ nhưng thật.',
      risk: 'Một số tính năng chẩn đoán của Windows ngừng. Không ảnh hưởng game.',
      action: { kind: 'manual', label: 'Cách tắt', steps: ['Settings → Privacy & security → Diagnostics & feedback → gửi dữ liệu: Required only.', 'Hoặc đặt dịch vụ DiagTrack sang Manual trong services.msc.'] }
    });
  }
  const sysmain = svc('SysMain');
  if (sysmain && String(sysmain.status).toLowerCase() === 'running') {
    const anyHdd = vols.some((v) => v.media === 'HDD');
    push({
      id: 'sysmain',
      sev: anyHdd ? 'ok' : 'info',
      title: anyHdd ? 'SysMain đang chạy — đúng cho máy có HDD' : 'SysMain đang chạy trên máy toàn SSD',
      detail: anyHdd
        ? 'SysMain nạp trước ứng dụng vào RAM. Trên HDD nó là thứ giảm cảm giác chậm; tắt đi sẽ tệ hơn.'
        : 'Trên SSD, SysMain gần như không còn tác dụng mà vẫn quét đĩa nền.',
      affects: 'I/O nền và RAM đệm.',
      gain: anyHdd ? '—' : 'Tắt bớt I/O nền không cần thiết.',
      risk: anyHdd ? '—' : 'Chậm hơn một chút khi mở ứng dụng lần đầu.',
      action: anyHdd ? null : { kind: 'manual', label: 'Cách tắt', steps: ['Win+R → services.msc → SysMain → Startup type: Manual → Stop.'] }
    });
  }
  if (isRunning('WSearch')) {
    push({
      id: 'wsearch',
      sev: 'info',
      title: 'Windows Search đang index',
      detail: 'Dịch vụ này quét tệp để tìm kiếm nhanh hơn. Trên ổ lớn, nó tạo I/O nền liên tục.',
      affects: 'Tốc độ tìm kiếm trong Start và File Explorer.',
      gain: 'Đặt Manual giảm I/O nền; tìm kiếm vẫn chạy khi mở.',
      risk: 'Tìm kiếm trong File Explorer chậm hơn rõ rệt.',
      action: { kind: 'manual', label: 'Cách đặt', steps: ['services.msc → Windows Search → Startup type: Manual.'] }
    });
  }

  /* — pagefile trên HDD — */
  const pfPath = String((raw.pagefile || {}).path || '');
  if (pfPath) {
    const letter = pfPath.slice(0, 2).toUpperCase() + ':';
    const pfVol = vols.find((v) => v.letter === letter);
    if (pfVol && pfVol.media === 'HDD') {
      push({
        id: 'pagefile-hdd',
        sev: 'warn',
        title: `Pagefile đang nằm trên HDD (${letter})`,
        detail: `Kích thước ${(raw.pagefile || {}).sizeMB || 0} MB. Khi RAM đầy, Windows ghi trang xuống đĩa cơ — mỗi lần như vậy là một cú khựng.`,
        affects: 'Toàn hệ thống khi RAM cạn.',
        gain: 'Chuyển pagefile sang SSD cắt độ trễ swap xuống hàng chục lần.',
        risk: 'Cần đủ chỗ trên SSD. Nên để Windows tự quản lý kích thước.',
        action: { kind: 'manual', label: 'Cách chuyển', steps: [
          'Win+R → sysdm.cpl → Advanced → Performance Settings → Advanced → Virtual memory Change.',
          'Bỏ "Automatically manage", chọn ổ HDD → No paging file.',
          'Chọn ổ SSD → System managed size → Set.',
          'Khởi động lại.'
        ] }
      });
    }
  }

  /* — máy ảo — */
  if (osInfo.vm) {
    push({
      id: 'vm',
      sev: 'info',
      title: `Đang chạy trong máy ảo: ${osInfo.vm}`,
      detail: 'Kết quả đo hiệu năng trong máy ảo không đại diện cho máy thật: CPU và đĩa bị chia sẻ với host.',
      affects: 'Mọi số đo hiệu năng.',
      gain: 'Chạy DEXS trên máy thật để có kết quả đúng.',
      risk: 'Không có.',
      action: null
    });
  }

  /* — pin — */
  const bat = raw.battery;
  if (bat && Number(bat.charge) > 0 && Number(bat.charge) < 40 && Number(bat.status) !== 2) {
    push({
      id: 'battery',
      sev: 'info',
      title: `Pin còn ${bat.charge}%`,
      detail: 'Windows hạ xung CPU và giảm độ sáng khi chạy pin, kể cả khi đã chọn High performance.',
      affects: 'Hiệu năng toàn máy.',
      gain: 'Cắm sạc khi chơi để CPU giữ xung cao.',
      risk: 'Không có.',
      action: null
    });
  }

  /* — dịch vụ khởi động nặng — */
  if (raw.tasks && Number(raw.tasks.enabled) > 18) {
    push({
      id: 'tasks',
      sev: 'info',
      title: `${raw.tasks.enabled} tác vụ không thuộc Microsoft đang bật`,
      detail: 'Mỗi tác vụ có thể đánh thức máy hoặc chạy nền theo lịch.',
      affects: 'I/O và CPU nền.',
      gain: 'Rà lại các tác vụ không dùng trong Task Scheduler.',
      risk: 'Tắt nhầm tác vụ của driver có thể mất chức năng cập nhật. Kiểm tra tên trước.',
      action: { kind: 'view', view: 'startup', label: 'Xem Khởi động', auto: false }
    });
  }

  /* — hồ sơ sạch — */
  const bad = F.filter((f) => f.sev === 'critical' || f.sev === 'warn').length;
  if (bad === 0) {
    push({
      id: 'all-clear',
      sev: 'ok',
      title: 'Không phát hiện vấn đề cần xử lý',
      detail: 'RAM, ổ đĩa, driver, dịch vụ nền và cấu hình game đều trong ngưỡng tốt cho máy này.',
      affects: '—',
      gain: '—',
      risk: '—',
      action: null
    });
  }

  return F;
}

function gradeOf(score) {
  if (score >= 90) return { letter: 'A', text: 'Rất tốt' };
  if (score >= 78) return { letter: 'B', text: 'Tốt, còn chỗ tối ưu' };
  if (score >= 62) return { letter: 'C', text: 'Cần xử lý vài mục' };
  if (score >= 45) return { letter: 'D', text: 'Đang chịu tải nặng' };
  return { letter: 'E', text: 'Cần dọn ngay' };
}

async function runDiagnose(force = false) {
  if (diagCache.running) return diagCache.running;
  const cached = await diagnoseCached();
  if (!force && cached && Date.now() - diagCache.at < 4 * 60 * 1000) return cached;

  diagCache.running = (async () => {
    const t0 = Date.now();
    const [rawIn, state] = await Promise.all([
      psJson(PS_DIAGNOSE, 180000).catch(() => null),
      getSystemState().catch(() => null)
    ]);
    const raw = rawIn || {};
    if (!state) throw new Error('Không đọc được trạng thái hệ thống.');

    const findings = buildFindings(raw, state);
    const counts = { critical: 0, warn: 0, info: 0, ok: 0 };
    for (const f of findings) counts[f.sev] = (counts[f.sev] || 0) + 1;

    const scorePart = Math.min(40, counts.critical * 12)
      + Math.min(30, counts.warn * 4)
      + Math.min(12, counts.info * 1);
    const score = Math.max(0, Math.round(100 - scorePart));
    const grade = gradeOf(score);

    const result = {
      at: new Date().toISOString(),
      tookMs: Date.now() - t0,
      score,
      grade,
      counts,
      profile: {
        os: raw.os || {},
        cpu: raw.cpu || {},
        ram: raw.ram || {},
        gpus: raw.gpus || [],
        disks: raw.disks || [],
        volumes: raw.volumes || [],
        adapters: raw.adapters || [],
        wifi: raw.wifi || {},
        av: raw.av || [],
        defender: raw.defender || {},
        firewall: raw.firewall || [],
        tuning: raw.tuning || {},
        priv: raw.priv || {},
        pending: raw.pending || {},
        pagefile: raw.pagefile || {},
        tasks: raw.tasks || {},
        battery: raw.battery || null,
        gameDirs: raw.gameDirs || [],
        tempTotalMB: raw.tempTotalMB || 0,
        ramUsedPct: state.ramUsedPct,
        ramFreeGB: state.ramFreeGB,
        processCount: state.processCount,
        startupCount: state.startupCount,
        startupTotal: state.startupTotal,
        admin: state.admin
      },
      findings,
      apps: raw.apps || [],
      services: raw.services || [],
      pnp: raw.pnp || [],
      temp: raw.temp || []
    };

    diagCache.data = result;
    diagCache.at = Date.now();
    await writeJsonFile(DIAG_FILE, result).catch(() => {});
    await appendLog({ action: 'diagnose', ok: true, score, counts, tookMs: result.tookMs }).catch(() => {});
    return result;
  })();

  try {
    return await diagCache.running;
  } finally {
    diagCache.running = null;
  }
}

/* ------------------------------------------------------------------ *
 * Elevation — relaunch this backend once, elevated, keeping the token so
 * the already-open window keeps working.
 * ------------------------------------------------------------------ */

function psSingle(s) {
  return "'" + String(s).replace(/'/g, "''") + "'";
}

async function requestElevation() {
  if (await isAdmin()) return { ok: true, already: true, message: 'Đã có quyền quản trị.' };

  const script = path.join(ROOT, 'Elevate.ps1');
  if (!fs.existsSync(script)) {
    return { ok: false, error: 'Không tìm thấy Elevate.ps1 trong thư mục DEXS.' };
  }

  const args = [
    '-NoProfile', '-ExecutionPolicy', 'Bypass',
    '-File', script,
    '-Port', String(activePort),
    '-Token', TOKEN,
    '-NodePath', process.execPath
  ].map(psSingle).join(',');

  const cmd = `Start-Process -FilePath 'powershell.exe' -Verb RunAs -WindowStyle Hidden -ArgumentList @(${args})`;

  return new Promise((resolve) => {
    // Resolve immediately: the elevated relaunch kills this process, so the HTTP
    // response must be on the wire before the UAC prompt even appears.
    let settled = false;
    const done = (v) => { if (!settled) { settled = true; resolve(v); } };

    const child = spawn('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', cmd
    ], { windowsHide: true });

    let err = '';
    child.stderr.on('data', (d) => { err += d.toString('utf8'); });
    child.on('close', (code) => {
      if (code !== 0) {
        appendLog({ action: 'elevate', ok: false, error: err.trim() }).catch(() => {});
        done({ ok: false, error: 'UAC bị huỷ hoặc Windows từ chối.', detail: err.trim() });
      } else {
        done({ ok: true, started: true, message: 'Đã gửi yêu cầu UAC. Chấp nhận hộp thoại để chuyển sang quyền quản trị.' });
      }
    });
    child.on('error', (e) => done({ ok: false, error: e.message }));

    setTimeout(() => done({ ok: true, started: true, pending: true, message: 'Đang chờ hộp thoại UAC.' }), 1200);
  });
}

/* ------------------------------------------------------------------ *
 * HTTP layer
 * ------------------------------------------------------------------ */

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon'
};

function sendJson(res, code, body) {
  const data = JSON.stringify(body);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(data)
  });
  res.end(data);
}

function readBody(req, limit = 1 << 20) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new Error('Body quá lớn')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch { reject(new Error('JSON không hợp lệ')); }
    });
  });
}

function tokenOk(req) {
  const given = req.headers['x-dexs-token'];
  if (typeof given !== 'string' || given.length !== TOKEN.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(given), Buffer.from(TOKEN));
  } catch {
    return false;
  }
}

async function serveStatic(req, res, urlPath) {
  let rel = decodeURIComponent(urlPath.split('?')[0]);
  if (rel === '/' || rel === '') rel = '/index.html';

  const isAsset = rel.startsWith('/assets/');
  const baseDir = isAsset ? path.join(ROOT, 'assets') : PUBLIC_DIR;
  const sub = isAsset ? rel.slice('/assets/'.length) : rel.replace(/^([/\\])+/, '');
  const filePath = path.join(baseDir, path.normalize(sub));

  if (!filePath.startsWith(baseDir)) { res.writeHead(403).end('forbidden'); return; }

  try {
    let data = await fs.promises.readFile(filePath);
    const ext = path.extname(filePath).toLowerCase();
    if (ext === '.html') {
      let html = data.toString('utf8').replace(/__DEXS_TOKEN__/g, TOKEN);
      html = html.replace(/(src|href)="\/([^"?]+\.(?:css|js|svg))"/g, (m, attr, file) => `${attr}="/${file}?v=${BUILD_ID}"`);
      data = Buffer.from(html, 'utf8');
      res.writeHead(200, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-store' });
      res.end(data);
      return;
    }
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      // Local-only server: never let the app window reuse a stale app.js or
      // styles.css across launches, or a fix shipped on disk would not appear.
      'Cache-Control': 'no-cache'
    });
    res.end(data);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('not found');
  }
}

async function handleApi(req, res, pathname, query) {
  // /api/health is the only unauthenticated route: the launcher polls it before the window opens.
  if (pathname === '/api/health') {
    return sendJson(res, 200, { ok: true, admin: await isAdmin(), port: activePort, version: features.APP_VERSION });
  }
  if (!tokenOk(req)) return sendJson(res, 401, { error: 'Sai phiên làm việc. Mở lại ứng dụng từ Start.bat.' });

  // Feature module routes (tweaks, update, footprint, network, chrome, riot).
  const featureBody = req.method === 'POST' ? await readBody(req) : null;
  const feature = await features.route(req.method, pathname, query, featureBody);
  if (feature) return sendJson(res, feature.status, feature.body);

  if (req.method === 'GET') {
    switch (pathname) {
      case '/api/state': return sendJson(res, 200, await getSystemState());

      case '/api/processes': {
        const list = (await sampleProcesses(query.get('force') === '1')).map(classify);
        list.sort((a, b) => b.memMB - a.memMB);
        return sendJson(res, 200, { processes: list, admin: await isAdmin() });
      }

      case '/api/startup': return sendJson(res, 200, await startupInventory());

      case '/api/startup/backups': {
        const store = await backupStore();
        return sendJson(res, 200, { items: Object.values(store.items || {}).sort((a, b) => String(b.at).localeCompare(String(a.at))) });
      }

      case '/api/rescan': {
        const data = await rescan(query.get('baseline') === '1');
        return sendJson(res, 200, data);
      }

      case '/api/riot/status': return sendJson(res, 200, await riotStatus());

      case '/api/diagnose': return sendJson(res, 200, await runDiagnose(query.get('force') === '1'));

      case '/api/diagnose/cached': {
        const d = await diagnoseCached();
        return sendJson(res, 200, d || { empty: true });
      }

      case '/api/clean/preview': {
        const rows = asArray(await psJson(PS_CLEAN_PREVIEW, 60000));
        const total = rows.reduce((s, r) => s + (r.mb || 0), 0);
        return sendJson(res, 200, { rows, totalMB: Math.round(total * 10) / 10 });
      }

      case '/api/log': {
        try {
          const raw = await fs.promises.readFile(LOG_FILE, 'utf8');
          const lines = raw.trim().split('\n').slice(-200).reverse();
          return sendJson(res, 200, { entries: lines.map((l) => { try { return JSON.parse(l); } catch { return { raw: l }; } }) });
        } catch {
          return sendJson(res, 200, { entries: [] });
        }
      }
      default: return sendJson(res, 404, { error: 'Không có endpoint ' + pathname });
    }
  }

  if (req.method === 'POST') {
    const body = featureBody || {};
    switch (pathname) {
      case '/api/processes/kill': {
        const pids = asArray(body.pids).map(Number).filter(Number.isInteger);
        if (!pids.length) return sendJson(res, 400, { error: 'Thiếu danh sách PID.' });
        return sendJson(res, 200, await killProcesses(pids));
      }
      case '/api/processes/priority': {
        const pid = Number(body.pid);
        if (!Number.isInteger(pid)) return sendJson(res, 400, { error: 'PID không hợp lệ.' });
        return sendJson(res, 200, await setPriority(pid, String(body.level || 'AboveNormal')));
      }
      case '/api/processes/trim': {
        const pids = asArray(body.pids).map(Number).filter(Number.isInteger);
        if (!pids.length) return sendJson(res, 400, { error: 'Thiếu danh sách PID.' });
        return sendJson(res, 200, await trimWorkingSets(pids));
      }
      case '/api/startup/action': {
        if (!body.id || !body.action) return sendJson(res, 400, { error: 'Thiếu id hoặc action.' });
        const result = await startupAction(String(body.id), String(body.action));
        invalidateStartup();
        return sendJson(res, 200, result);
      }
      case '/api/rescan/baseline': return sendJson(res, 200, await rescan(true));
      case '/api/riot/optimize': return sendJson(res, 200, await riotOptimize({ stopBackground: !!body.stopBackground }));
      case '/api/elevate': return sendJson(res, 200, await requestElevation());
      case '/api/clean/run': {
        const out = await psJson(PS_CLEAN_RUN, 120000);
        await appendLog({ action: 'clean', ok: true, freedMB: out?.freedMB, removed: out?.removed });
        return sendJson(res, 200, { ok: true, ...out, message: `Đã xoá ${out?.removed ?? 0} tệp, giải phóng ${out?.freedMB ?? 0} MB.` });
      }
      default: return sendJson(res, 404, { error: 'Không có endpoint ' + pathname });
    }
  }

  return sendJson(res, 405, { error: 'Method không hỗ trợ.' });
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  if (url.pathname.startsWith('/api/')) {
    handleApi(req, res, url.pathname, url.searchParams).catch((err) => {
      logError(err);
      sendJson(res, 500, { error: err.message || 'Lỗi không xác định' });
    });
    return;
  }
  serveStatic(req, res, url.pathname).catch((err) => {
    logError(err);
    res.writeHead(500).end('server error');
  });
});

function listen(port, attempt = 0) {
  server.once('error', (err) => {
    if (err.code === 'EADDRINUSE' && attempt < 6) {
      listen(port + 1, attempt + 1);
      return;
    }
    console.error('[DEXS] ' + err.message);
    process.exit(1);
  });
  server.listen(port, '127.0.0.1', async () => {
    activePort = port;
    const admin = await isAdmin();
    console.log(`[DEXS] http://127.0.0.1:${port}  admin=${admin}  token=${TOKEN.slice(0, 8)}…`);
    fs.writeFileSync(path.join(DATA_DIR, 'runtime.json'), JSON.stringify({
      port, token: TOKEN, admin, pid: process.pid, at: new Date().toISOString()
    }, null, 2), 'utf8');

    // Warm the machine scan the moment the backend is up, so the first paint of
    // the diagnosis view already has real data instead of an empty skeleton.
    // This must run elevated too: at that point /api/diagnose and the warm run
    // share diagCache.running, so the page joins this scan instead of forking one.
    setTimeout(() => { runDiagnose(false).catch(() => {}); }, 1800);
  });
}

listen(BASE_PORT);

process.on('uncaughtException', (err) => logError(err));
process.on('unhandledRejection', (err) => logError(err));
