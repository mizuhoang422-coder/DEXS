'use strict';
/*
 * DEXS feature module — tweaks, updates, app footprint, network, Chrome, Riot pre-flight.
 * file: features.js | runtime: Node.js >= 18 on Windows 10/11 | zero npm dependencies
 *
 * Every mutating action snapshots what it changes and returns the exact path of
 * the restore data. Nothing here deletes a file permanently: footprint cleanup
 * moves to data/quarantine and writes a restore script.
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const APP_VERSION = '1.1.0';

module.exports = function createFeatures(ctx) {
  const { ps, psJson, appendLog, isAdmin, ROOT, DATA_DIR, TWEAKS } = ctx;

  const TWEAK_STORE = path.join(DATA_DIR, 'tweaks-backup.json');
  const NET_STORE = path.join(DATA_DIR, 'network-backup.json');
  const UPDATE_CONFIG = path.join(DATA_DIR, 'update-config.json');
  const LOCAL_MANIFEST = path.join(ROOT, 'update.json');
  const UPDATE_DIR = path.join(DATA_DIR, 'updates');
  const QUARANTINE_DIR = path.join(DATA_DIR, 'quarantine');

  const psq = (s) => String(s == null ? '' : s).replace(/'/g, "''");
  const arr = (v) => (v == null ? [] : Array.isArray(v) ? v : [v]);

  async function readJson(file, fallback) {
    try {
      const raw = await fs.promises.readFile(file, 'utf8');
      return JSON.parse(raw.replace(/^\uFEFF/, ''));
    } catch {
      return fallback;
    }
  }

  async function writeJson(file, value) {
    await fs.promises.mkdir(path.dirname(file), { recursive: true });
    const tmp = file + '.tmp';
    await fs.promises.writeFile(tmp, JSON.stringify(value, null, 2), 'utf8');
    await fs.promises.rename(tmp, file);
  }

  const adminGate = async () => ({
    status: 403,
    body: {
      ok: false,
      needsAdmin: true,
      error: 'Cần quyền quản trị để đổi registry HKLM hoặc dịch vụ. Bấm "Cấp quyền" trong ứng dụng rồi thử lại.'
    }
  });

  /* ------------------------------------------------------------------ *
   * Tweaks — snapshot, apply, undo
   * ------------------------------------------------------------------ */

  function valueLiteral(value, type) {
    if (type === 'DWord' || type === 'QWord') return String(Number(value) || 0);
    if (type === 'Binary') {
      const bytes = Array.isArray(value) ? value : [];
      return '([byte[]]@(' + bytes.join(',') + '))';
    }
    if (type === 'MultiString') {
      const list = Array.isArray(value) ? value : [value];
      return '([string[]]@(' + list.map((v) => `'${psq(v)}'`).join(',') + '))';
    }
    return `'${psq(value)}'`;
  }

  function snapshotScript(ops) {
    const L = ['$out = @()'];
    ops.forEach((op, i) => {
      if (op.kind === 'reg') {
        L.push(
`$p = '${psq(op.path)}'
$n = '${psq(op.name)}'
$k = Get-Item -LiteralPath $p -ErrorAction SilentlyContinue
$has = $false; $v = $null; $t = $null
if ($k -and ($k.GetValueNames() -contains $n)) { $has = $true; $v = $k.GetValue($n, $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames); $t = $k.GetValueKind($n).ToString() }
$out += [pscustomobject]@{ i = ${i}; kind = 'reg'; path = $p; name = $n; existed = $has; value = $v; type = $t }`);
      } else {
        L.push(
`$s = Get-CimInstance Win32_Service -Filter "Name='${psq(op.name)}'" -ErrorAction SilentlyContinue
$out += [pscustomobject]@{ i = ${i}; kind = 'svc'; name = '${psq(op.name)}'; existed = [bool]$s; status = $(if ($s) { [string]$s.State } else { '' }); startType = $(if ($s) { [string]$s.StartMode } else { '' }) }`);
      }
    });
    L.push('ConvertTo-Json -InputObject @($out) -Compress -Depth 6');
    return L.join('\n');
  }

  function applyScript(ops) {
    const L = ['$res = @()'];
    ops.forEach((op, i) => {
      if (op.kind === 'reg') {
        const lit = valueLiteral(op.value, op.type || 'DWord');
        L.push(
`try {
  New-Item -Path '${psq(op.path)}' -Force -ErrorAction Stop | Out-Null
  Set-ItemProperty -LiteralPath '${psq(op.path)}' -Name '${psq(op.name)}' -Value ${lit} -Type ${op.type || 'DWord'} -ErrorAction Stop
  $res += [pscustomobject]@{ i = ${i}; ok = $true }
} catch { $res += [pscustomobject]@{ i = ${i}; ok = $false; err = $_.Exception.Message } }`);
      } else {
        L.push(
`try {
  Set-Service -Name '${psq(op.name)}' -StartupType ${op.start || 'Disabled'} -ErrorAction Stop
  Stop-Service -Name '${psq(op.name)}' -Force -ErrorAction SilentlyContinue
  $res += [pscustomobject]@{ i = ${i}; ok = $true }
} catch { $res += [pscustomobject]@{ i = ${i}; ok = $false; err = $_.Exception.Message } }`);
      }
    });
    L.push('ConvertTo-Json -InputObject @($res) -Compress -Depth 4');
    return L.join('\n');
  }

  function undoScript(snapshot) {
    const L = ['$res = @()'];
    const startMap = { Auto: 'Automatic', Manual: 'Manual', Disabled: 'Disabled' };
    snapshot.forEach((s, i) => {
      if (s.kind === 'reg') {
        if (s.existed) {
          const type = s.type || 'String';
          L.push(
`try {
  Set-ItemProperty -LiteralPath '${psq(s.path)}' -Name '${psq(s.name)}' -Value ${valueLiteral(s.value, type)} -Type ${type} -ErrorAction Stop
  $res += [pscustomobject]@{ i = ${i}; ok = $true }
} catch { $res += [pscustomobject]@{ i = ${i}; ok = $false; err = $_.Exception.Message } }`);
        } else {
          L.push(
`try {
  Remove-ItemProperty -LiteralPath '${psq(s.path)}' -Name '${psq(s.name)}' -ErrorAction SilentlyContinue
  $res += [pscustomobject]@{ i = ${i}; ok = $true }
} catch { $res += [pscustomobject]@{ i = ${i}; ok = $false; err = $_.Exception.Message } }`);
        }
      } else {
        const st = startMap[s.startType] || 'Manual';
        L.push(
`try {
  Set-Service -Name '${psq(s.name)}' -StartupType ${st} -ErrorAction Stop
  if ('${psq(s.status)}' -eq 'Running') { Start-Service -Name '${psq(s.name)}' -ErrorAction SilentlyContinue }
  $res += [pscustomobject]@{ i = ${i}; ok = $true }
} catch { $res += [pscustomobject]@{ i = ${i}; ok = $false; err = $_.Exception.Message } }`);
      }
    });
    L.push('ConvertTo-Json -InputObject @($res) -Compress -Depth 4');
    return L.join('\n');
  }

  async function tweaksView() {
    const store = await readJson(TWEAK_STORE, { items: {} });
    return {
      version: APP_VERSION,
      admin: await isAdmin(),
      items: TWEAKS.map((t) => ({
        id: t.id,
        name: t.name,
        group: t.group,
        risk: t.risk,
        restart: !!t.restart,
        summary: t.summary,
        what: t.what,
        impact: t.impact,
        applied: !!store.items[t.id],
        appliedAt: store.items[t.id] ? store.items[t.id].at : null
      }))
    };
  }

  async function applyTweak(id) {
    const t = TWEAKS.find((x) => x.id === id);
    if (!t) return { status: 404, body: { ok: false, error: 'Không có tweak ' + id } };
    if (!(await isAdmin())) return adminGate();

    const store = await readJson(TWEAK_STORE, { items: {} });
    if (store.items[id]) {
      return { status: 200, body: { ok: true, already: true, message: t.name + ' đã áp dụng trước đó.' } };
    }

    const snapshot = arr(await psJson(snapshotScript(t.ops), 60000));
    const result = arr(await psJson(applyScript(t.ops), 90000));
    const applied = result.filter((r) => r && r.ok).length;
    if (applied === 0) {
      return {
        status: 500,
        body: {
          ok: false,
          error: 'Không ghi được giá trị nào. Kiểm tra quyền quản trị hoặc tên dịch vụ.',
          details: result
        }
      };
    }

    store.items[id] = { at: new Date().toISOString(), name: t.name, snapshot };
    await writeJson(TWEAK_STORE, store);
    await appendLog({ action: 'tweak-apply', id, ok: true, applied, total: t.ops.length });

    return {
      status: 200,
      body: {
        ok: applied === t.ops.length,
        applied,
        total: t.ops.length,
        restart: !!t.restart,
        details: result,
        message: applied === t.ops.length
          ? `Đã áp dụng ${t.name}.`
          : `Áp dụng một phần ${applied}/${t.ops.length} thao tác của ${t.name}.`
      }
    };
  }

  async function undoTweak(id) {
    if (!(await isAdmin())) return adminGate();
    const store = await readJson(TWEAK_STORE, { items: {} });
    const entry = store.items[id];
    if (!entry) return { status: 404, body: { ok: false, error: 'Tweak này chưa được áp dụng hoặc không có bản lưu.' } };

    const result = arr(await psJson(undoScript(entry.snapshot || []), 90000));
    const restored = result.filter((r) => r && r.ok).length;
    delete store.items[id];
    await writeJson(TWEAK_STORE, store);
    await appendLog({ action: 'tweak-undo', id, ok: true, restored });

    return {
      status: 200,
      body: {
        ok: restored > 0,
        restored,
        total: (entry.snapshot || []).length,
        details: result,
        message: `Đã hoàn tác ${entry.name || id} về trạng thái trước đó.`
      }
    };
  }

  async function undoAllTweaks() {
    if (!(await isAdmin())) return adminGate();
    const store = await readJson(TWEAK_STORE, { items: {} });
    const ids = Object.keys(store.items);
    if (!ids.length) return { status: 200, body: { ok: true, restored: 0, message: 'Không có tweak nào đang bật.' } };

    const lines = [];
    let restored = 0;
    for (const id of ids) {
      const entry = store.items[id];
      const result = arr(await psJson(undoScript(entry.snapshot || []), 90000));
      const ok = result.filter((r) => r && r.ok).length;
      restored += ok;
      lines.push({ id, name: entry.name, restored: ok, total: (entry.snapshot || []).length });
      delete store.items[id];
    }
    await writeJson(TWEAK_STORE, store);
    await appendLog({ action: 'tweak-undo-all', ok: true, restored });
    return { status: 200, body: { ok: true, restored, items: lines, message: `Đã hoàn tác ${ids.length} tweak.` } };
  }

  /* ------------------------------------------------------------------ *
   * Updates — manifest check + verified download
   * ------------------------------------------------------------------ */

  const cmpVersion = (a, b) => {
    const pa = String(a || '0').split('.').map((n) => parseInt(n, 10) || 0);
    const pb = String(b || '0').split('.').map((n) => parseInt(n, 10) || 0);
    for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
      const d = (pa[i] || 0) - (pb[i] || 0);
      if (d !== 0) return d > 0 ? 1 : -1;
    }
    return 0;
  };

  async function fetchJson(url, timeout = 7000) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeout);
    try {
      const r = await fetch(url, {
        signal: ctrl.signal,
        headers: { 'accept': 'application/json', 'user-agent': 'DEXS/' + APP_VERSION }
      });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return await r.json();
    } finally {
      clearTimeout(timer);
    }
  }

  async function checkUpdate() {
    const cfg = await readJson(UPDATE_CONFIG, {});
    const feed = String(cfg.url || '').trim();
    let manifest = null;
    let source = 'local';
    let feedError = null;

    if (feed) {
      try {
        manifest = await fetchJson(feed);
        source = feed;
      } catch (err) {
        feedError = err.message;
      }
    }
    if (!manifest) {
      manifest = await readJson(LOCAL_MANIFEST, null);
      if (feedError && manifest) source = 'local (feed lỗi: ' + feedError + ')';
    }
    if (!manifest) {
      return {
        current: APP_VERSION,
        available: false,
        source,
        feedError,
        error: 'Chưa có manifest cập nhật (update.json) và chưa cấu hình feed.'
      };
    }

    const latest = String(manifest.version || APP_VERSION);
    return {
      current: APP_VERSION,
      latest,
      available: cmpVersion(latest, APP_VERSION) > 0,
      source,
      feedError,
      notes: arr(manifest.notes),
      url: manifest.url || '',
      sha256: manifest.sha256 || '',
      size: manifest.size || 0,
      published: manifest.published || '',
      mandatory: !!manifest.mandatory,
      admin: await isAdmin()
    };
  }

  async function saveUpdateConfig(url) {
    const clean = String(url || '').trim();
    if (clean && !/^https?:\/\//i.test(clean)) {
      return { status: 400, body: { ok: false, error: 'Feed phải là URL http(s) tới file JSON manifest.' } };
    }
    await writeJson(UPDATE_CONFIG, { url: clean, at: new Date().toISOString() });
    return { status: 200, body: { ok: true, url: clean, message: clean ? 'Đã lưu feed cập nhật.' : 'Đã xoá feed, dùng manifest nội bộ.' } };
  }

  async function downloadUpdate(body) {
    const url = String(body.url || '').trim();
    const version = String(body.version || '0').replace(/[^\d.]/g, '') || '0';
    if (!/^https?:\/\//i.test(url)) {
      return { status: 400, body: { ok: false, error: 'Thiếu URL gói cập nhật hợp lệ.' } };
    }

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 120000);
    try {
      const r = await fetch(url, { signal: ctrl.signal, headers: { 'user-agent': 'DEXS/' + APP_VERSION } });
      if (!r.ok) return { status: 502, body: { ok: false, error: 'Tải thất bại: HTTP ' + r.status } };

      const declared = Number(r.headers.get('content-length') || 0);
      if (declared > 300 * 1024 * 1024) {
        return { status: 413, body: { ok: false, error: 'Gói lớn hơn 300 MB — từ chối để tránh ghi đầy ổ.' } };
      }

      const buf = Buffer.from(await r.arrayBuffer());
      const hash = crypto.createHash('sha256').update(buf).digest('hex');
      const expected = String(body.sha256 || '').toLowerCase().trim();
      if (expected && hash !== expected) {
        return {
          status: 400,
          body: { ok: false, error: 'SHA-256 không khớp — gói đã bị hỏng hoặc bị thay đổi.', expected, actual: hash }
        };
      }

      await fs.promises.mkdir(UPDATE_DIR, { recursive: true });
      const file = path.join(UPDATE_DIR, `dexs-${version}-${hash.slice(0, 8)}.zip`);
      await fs.promises.writeFile(file, buf);
      await appendLog({ action: 'update-download', version, ok: true, bytes: buf.length, sha256: hash });

      return {
        status: 200,
        body: {
          ok: true,
          file,
          bytes: buf.length,
          sha256: hash,
          verified: !!expected,
          message: expected ? 'Đã tải và xác minh SHA-256.' : 'Đã tải (manifest không kèm SHA-256 để đối chiếu).'
        }
      };
    } finally {
      clearTimeout(timer);
    }
  }

  function applyUpdate(body) {
    const file = String(body.file || '');
    const version = String(body.version || '');
    if (!file || !fs.existsSync(file)) {
      return { status: 400, body: { ok: false, error: 'Không thấy gói cập nhật đã tải trên đĩa.' } };
    }
    const script = path.join(ROOT, 'Update.ps1');
    if (!fs.existsSync(script)) {
      return { status: 500, body: { ok: false, error: 'Thiếu Update.ps1 trong thư mục DEXS.' } };
    }

    const { spawn } = require('child_process');
    const ps = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const child = spawn(ps, [
      '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script,
      '-Zip', file, '-Root', ROOT, '-Version', version
    ], { detached: true, stdio: 'ignore', windowsHide: true });
    child.unref();

    return {
      status: 200,
      body: {
        ok: true,
        message: 'Đã bắt đầu cập nhật. DEXS sẽ đóng, thay thế tệp rồi mở lại.',
        note: 'Đừng tắt máy trong ~20 giây. Nếu có lỗi, xem data/update.log.'
      }
    };
  }

  /* ------------------------------------------------------------------ *
   * App footprint — search installed apps, trace every trace they leave,
   * quarantine the leftovers with a restore script.
   * ------------------------------------------------------------------ */

  async function footprintSearch(q) {
    const needle = String(q || '').trim();
    if (needle.length < 2) {
      return { status: 400, body: { ok: false, error: 'Nhập ít nhất 2 ký tự để tìm ứng dụng.' } };
    }

    const script = `
$q = '${psq(needle)}'
$rows = @()
$keys = @(
  'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*',
  'HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*',
  'HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*'
)
foreach ($k in $keys) {
  $entries = @(Get-ItemProperty $k -ErrorAction SilentlyContinue)
  foreach ($e in $entries) {
    $dn = [string]$e.DisplayName
    if ($dn -and $dn.IndexOf($q, [StringComparison]::OrdinalIgnoreCase) -ge 0) {
      $rows += [pscustomobject]@{
        name = $dn
        version = [string]$e.DisplayVersion
        publisher = [string]$e.Publisher
        location = [string]$e.InstallLocation
        uninstall = [string]$e.UninstallString
        quiet = [string]$e.QuietUninstallString
        sizeMB = [math]::Round(([double]($e.EstimatedSize) / 1024), 1)
        scope = $(if ($k -like 'HKCU*') { 'user' } else { 'machine' })
        source = 'registry'
      }
    }
  }
}
$packages = @(Get-AppxPackage -ErrorAction SilentlyContinue)
foreach ($pkg in $packages) {
  $n = [string]$pkg.Name
  if ($n -and $n.IndexOf($q, [StringComparison]::OrdinalIgnoreCase) -ge 0) {
    $rows += [pscustomobject]@{
      name = $n
      version = [string]$pkg.Version
      publisher = [string]$pkg.Publisher
      location = [string]$pkg.InstallLocation
      uninstall = ('Appx:' + $pkg.PackageFullName)
      quiet = ''
      sizeMB = 0
      scope = 'appx'
      source = 'appx'
    }
  }
}
ConvertTo-Json -InputObject @($rows) -Compress -Depth 5`;

    const rows = arr(await psJson(script, 120000));
    const seen = new Set();
    const items = rows.filter((r) => {
      const key = (r.name || '') + '|' + (r.version || '');
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    }).sort((a, b) => String(a.name).localeCompare(String(b.name)));

    return { status: 200, body: { ok: true, query: needle, items } };
  }

  async function footprintTrace(body) {
    const name = String(body.name || '').trim();
    let folder = String(body.path || '').trim().replace(/^"|"$/g, '');
    if (!name && !folder) {
      return { status: 400, body: { ok: false, error: 'Thiếu tên ứng dụng hoặc đường dẫn cài đặt.' } };
    }
    if (folder && !/^[a-zA-Z]:\\/.test(folder)) {
      return { status: 400, body: { ok: false, error: 'Đường dẫn phải là đường dẫn tuyệt đối trên ổ đĩa.' } };
    }

    const script = `
$name = '${psq(name)}'
$folder = '${psq(folder)}'
$exists = $false; $fileCount = 0; $sizeMB = 0
if ($folder -and (Test-Path -LiteralPath $folder)) {
  $exists = $true
  $items = @(Get-ChildItem -LiteralPath $folder -Recurse -Force -File -ErrorAction SilentlyContinue)
  $fileCount = $items.Count
  $sum = ($items | Measure-Object -Property Length -Sum).Sum
  if ($sum) { $sizeMB = [math]::Round(($sum / 1MB), 1) }
}
$services = @()
if ($folder) {
  $services = @(Get-CimInstance Win32_Service -ErrorAction SilentlyContinue | Where-Object { $_.PathName -and $_.PathName.IndexOf($folder, [StringComparison]::OrdinalIgnoreCase) -ge 0 } | Select-Object Name, DisplayName, State, StartMode, PathName)
}
$tasks = @()
$allTasks = @(Get-ScheduledTask -ErrorAction SilentlyContinue)
foreach ($t in $allTasks) {
  foreach ($a in @($t.Actions)) {
    if (-not $a.Execute) { continue }
    $hit = $false
    if ($folder -and $a.Execute.IndexOf($folder, [StringComparison]::OrdinalIgnoreCase) -ge 0) { $hit = $true }
    if (-not $hit -and $name -and $a.Execute.IndexOf($name, [StringComparison]::OrdinalIgnoreCase) -ge 0) { $hit = $true }
    if ($hit) { $tasks += [pscustomobject]@{ name = $t.TaskName; path = $t.TaskPath; execute = $a.Execute; args = $a.Arguments } }
  }
}
$runs = @()
$runKeys = @(
  'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run',
  'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\RunOnce',
  'HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run',
  'HKLM:\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Run'
)
foreach ($rk in $runKeys) {
  $item = Get-Item -LiteralPath $rk -ErrorAction SilentlyContinue
  if (-not $item) { continue }
  foreach ($n in $item.GetValueNames()) {
    $v = [string]$item.GetValue($n)
    $hit = $false
    if ($folder -and $v.IndexOf($folder, [StringComparison]::OrdinalIgnoreCase) -ge 0) { $hit = $true }
    if (-not $hit -and $name -and $v.IndexOf($name, [StringComparison]::OrdinalIgnoreCase) -ge 0) { $hit = $true }
    if ($hit) { $runs += [pscustomobject]@{ key = $rk; name = $n; value = $v } }
  }
}
$procs = @()
if ($folder) {
  $procs = @(Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.Path.IndexOf($folder, [StringComparison]::OrdinalIgnoreCase) -ge 0 } | Select-Object Id, ProcessName, Path)
}
$appPaths = @()
$appKeys = @(Get-Item 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\*', 'HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\App Paths\\*' -ErrorAction SilentlyContinue)
foreach ($k in $appKeys) {
  $def = [string]$k.GetValue('')
  if ($folder -and $def -and $def.IndexOf($folder, [StringComparison]::OrdinalIgnoreCase) -ge 0) {
    $appPaths += [pscustomobject]@{ key = ($k.Name -replace '^HKEY_LOCAL_MACHINE', 'HKLM:'); path = $def }
  }
}
$leftovers = @()
if ($name) {
  foreach ($base in @($env:ProgramData, $env:LOCALAPPDATA, $env:APPDATA)) {
    if (-not $base -or -not (Test-Path -LiteralPath $base)) { continue }
    $dirs = @(Get-ChildItem -LiteralPath $base -Directory -ErrorAction SilentlyContinue)
    foreach ($d in $dirs) {
      if ($d.Name.IndexOf($name, [StringComparison]::OrdinalIgnoreCase) -ge 0) { $leftovers += $d.FullName }
    }
  }
}
[pscustomobject]@{
  name = $name; folder = $folder; exists = $exists; fileCount = $fileCount; sizeMB = $sizeMB
  services = $services; tasks = $tasks; runs = $runs; processes = $procs; appPaths = $appPaths; leftovers = $leftovers
} | ConvertTo-Json -Compress -Depth 6`;

    const data = (await psJson(script, 180000)) || {};
    return { status: 200, body: { ok: true, ...data } };
  }

  async function footprintQuarantine(body) {
    if (!(await isAdmin())) return adminGate();

    const name = String(body.name || 'app').trim();
    const folder = String(body.path || '').trim().replace(/^"|"$/g, '');
    const services = arr(body.services).map((s) => String(s)).filter(Boolean);
    const tasks = arr(body.tasks).filter((t) => t && t.name);
    const runs = arr(body.runs).filter((r) => r && r.key && r.name);
    const regKeys = arr(body.regKeys).map((k) => String(k)).filter(Boolean);

    if (!folder && !services.length && !tasks.length && !runs.length && !regKeys.length) {
      return { status: 400, body: { ok: false, error: 'Không có gì để dọn: thiếu thư mục, dịch vụ, task và registry.' } };
    }
    if (folder && !/^[a-zA-Z]:\\/.test(folder)) {
      return { status: 400, body: { ok: false, error: 'Đường dẫn thư mục không hợp lệ.' } };
    }

    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const safeName = name.replace(/[^\w.-]+/g, '_').slice(0, 40) || 'app';
    const target = path.join(QUARANTINE_DIR, stamp + '-' + safeName);
    await fs.promises.mkdir(target, { recursive: true });

    const manifest = {
      at: new Date().toISOString(),
      name,
      folder,
      services,
      tasks,
      runs,
      regKeys,
      quarantine: target,
      restoreScript: path.join(target, 'restore.ps1')
    };
    await writeJson(path.join(target, 'manifest.json'), manifest);

    const restore = [
      '# DEXS quarantine restore - chay voi quyen Administrator',
      '$ErrorActionPreference = "Continue"',
      `$target = '${psq(target)}'`,
      folder ? `if (Test-Path -LiteralPath '${psq(folder)}') { Write-Host 'Thu muc dich da ton tai, bo qua.' } elseif (Test-Path -LiteralPath (Join-Path $target 'app')) { Move-Item -LiteralPath (Join-Path $target 'app') -Destination '${psq(folder)}' -Force }` : '',
      ...services.map((s) => `Set-Service -Name '${psq(s)}' -StartupType Manual -ErrorAction SilentlyContinue; Start-Service -Name '${psq(s)}' -ErrorAction SilentlyContinue`),
      ...tasks.map((t) => `Enable-ScheduledTask -TaskPath '${psq(t.path || '\\')}' -TaskName '${psq(t.name)}' -ErrorAction SilentlyContinue | Out-Null`),
      ...regKeys.map((k, i) => `reg import (Join-Path $target 'reg-${i}.reg') 2>$null`),
      ...runs.map((r) => `New-Item -Path '${psq(r.key)}' -Force | Out-Null; Set-ItemProperty -LiteralPath '${psq(r.key)}' -Name '${psq(r.name)}' -Value '${psq(r.value)}' -ErrorAction SilentlyContinue`),
      'Write-Host "Khoi phuc xong. Mo lai ung dung de kiem tra."'
    ].filter(Boolean).join('\r\n');
    await fs.promises.writeFile(path.join(target, 'restore.ps1'), restore, 'utf8');

    const lines = [
      '$out = [ordered]@{ moved = $false; regExported = @(); servicesDisabled = @(); tasksDisabled = @(); runsRemoved = @(); errors = @() }',
      `$target = '${psq(target)}'`
    ];

    if (folder) {
      lines.push(
`$procs = @(Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.Path.IndexOf('${psq(folder)}', [StringComparison]::OrdinalIgnoreCase) -ge 0 })
foreach ($p in $procs) { try { Stop-Process -Id $p.Id -Force -ErrorAction Stop } catch { $out.errors += ('kill ' + $p.ProcessName + ': ' + $_.Exception.Message) } }
if (Test-Path -LiteralPath '${psq(folder)}') {
  try { Move-Item -LiteralPath '${psq(folder)}' -Destination (Join-Path $target 'app') -Force -ErrorAction Stop; $out.moved = $true }
  catch { $out.errors += ('move: ' + $_.Exception.Message) }
}`
      );
    }

    regKeys.forEach((k, i) => {
      lines.push(
`try { $null = & reg.exe export '${psq(k)}' (Join-Path $target 'reg-${i}.reg') /y 2>&1; $out.regExported += '${psq(k)}' } catch { $out.errors += ('reg export: ' + $_.Exception.Message) }`
      );
    });

    services.forEach((s) => {
      lines.push(
`try { Set-Service -Name '${psq(s)}' -StartupType Disabled -ErrorAction Stop; Stop-Service -Name '${psq(s)}' -Force -ErrorAction SilentlyContinue; $out.servicesDisabled += '${psq(s)}' } catch { $out.errors += ('service ${psq(s)}: ' + $_.Exception.Message) }`
      );
    });

    tasks.forEach((t) => {
      lines.push(
`try { Disable-ScheduledTask -TaskPath '${psq(t.path || '\\')}' -TaskName '${psq(t.name)}' -ErrorAction Stop | Out-Null; $out.tasksDisabled += '${psq(t.name)}' } catch { $out.errors += ('task ${psq(t.name)}: ' + $_.Exception.Message) }`
      );
    });

    runs.forEach((r) => {
      lines.push(
`try { Remove-ItemProperty -LiteralPath '${psq(r.key)}' -Name '${psq(r.name)}' -ErrorAction Stop; $out.runsRemoved += '${psq(r.name)}' } catch { $out.errors += ('run ${psq(r.name)}: ' + $_.Exception.Message) }`
      );
    });

    lines.push('ConvertTo-Json -InputObject $out -Compress -Depth 4');
    const result = (await psJson(lines.join('\n'), 180000)) || {};
    await appendLog({ action: 'footprint-quarantine', name, folder, ok: !(result.errors || []).length, target });

    return {
      status: 200,
      body: {
        ok: true,
        ...result,
        quarantine: target,
        restore: path.join(target, 'restore.ps1'),
        message: `Đã chuyển vào vùng cách ly: ${target}. Chạy restore.ps1 để hoàn nguyên.`
      }
    };
  }

  async function footprintUninstall(body) {
    const cmd = String(body.uninstall || '').trim();
    if (!cmd) return { status: 400, body: { ok: false, error: 'Thiếu lệnh gỡ cài đặt.' } };

    if (cmd.toLowerCase().startsWith('appx:')) {
      const pkg = cmd.slice(6);
      if (!(await isAdmin())) return adminGate();
      await ps(`Remove-AppxPackage -Package '${psq(pkg)}' -ErrorAction SilentlyContinue`, 120000);
      await appendLog({ action: 'footprint-uninstall', target: pkg, type: 'appx', ok: true });
      return { status: 200, body: { ok: true, message: 'Đã gỡ gói Store ' + pkg + '.', then: 'trace' } };
    }

    const script = `Start-Process -FilePath $env:SystemRoot\\System32\\cmd.exe -ArgumentList '/c', '${psq(cmd)}' -Wait`;
    const { spawn } = require('child_process');
    const psExe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const child = spawn(psExe, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-Command', script], {
      detached: true, stdio: 'ignore', windowsHide: true
    });
    child.unref();
    await appendLog({ action: 'footprint-uninstall', target: cmd, ok: true });
    return {
      status: 200,
      body: {
        ok: true,
        message: 'Đã mở trình gỡ cài đặt gốc. Hoàn tất các bước trong cửa sổ đó rồi bấm "Dò lại" để tìm phần còn sót.',
        then: 'trace'
      }
    };
  }

  /* ------------------------------------------------------------------ *
   * Network — measure, explain, fix one named lever at a time
   * ------------------------------------------------------------------ */

  function parseWifi(text) {
    const grab = (re) => {
      const m = String(text || '').match(re);
      return m ? m[1].trim() : '';
    };
    return {
      ssid: grab(/^\s*SSID\s*:\s*(.+)$/m),
      bssid: grab(/^\s*BSSID\s*:\s*(.+)$/m),
      state: grab(/^\s*State\s*:\s*(.+)$/m),
      radio: grab(/^\s*Radio type\s*:\s*(.+)$/m),
      channel: grab(/^\s*Channel\s*:\s*(\d+)/m),
      receiveRate: grab(/^\s*Receive rate \(Mbps\)\s*:\s*([\d.]+)/m),
      transmitRate: grab(/^\s*Transmit rate \(Mbps\)\s*:\s*([\d.]+)/m),
      signal: grab(/^\s*Signal\s*:\s*(\d+)%/m)
    };
  }

  async function networkScan() {
    const script = `
$defRoute = Get-NetRoute -DestinationPrefix '0.0.0.0/0' -ErrorAction SilentlyContinue | Sort-Object RouteMetric | Select-Object -First 1
$gw = if ($defRoute) { $defRoute.NextHop } else { '' }
$defIfIndex = if ($defRoute) { [int]$defRoute.InterfaceIndex } else { 0 }
$defIfName = if ($defRoute) { [string](Get-NetAdapter -InterfaceIndex $defRoute.InterfaceIndex -ErrorAction SilentlyContinue).Name } else { '' }
function PingStat([string]$target) {
  $r = @(Test-Connection -ComputerName $target -Count 4 -ErrorAction SilentlyContinue)
  if (-not $r -or $r.Count -eq 0) { return [pscustomobject]@{ target = $target; recv = 0; loss = 100; avg = $null; min = $null; max = $null } }
  $times = @($r | ForEach-Object { [int]$_.ResponseTime })
  $stat = $times | Measure-Object -Average -Minimum -Maximum
  [pscustomobject]@{ target = $target; recv = $r.Count; loss = [math]::Round((4 - $r.Count) / 4 * 100); avg = [math]::Round($stat.Average); min = $stat.Minimum; max = $stat.Maximum }
}
$pings = @()
if ($gw) { $pings += PingStat $gw }
$pings += PingStat '1.1.1.1'
$pings += PingStat '8.8.8.8'
$dns = @()
foreach ($h in @('www.google.com', 'www.riotgames.com', 'cdn.cloudflare.steamstatic.com')) {
  $sw = [Diagnostics.Stopwatch]::StartNew()
  $ok = $false
  try { $null = [System.Net.Dns]::GetHostAddresses($h); $ok = $true } catch { }
  $sw.Stop()
  $dns += [pscustomobject]@{ host = $h; ms = $sw.ElapsedMilliseconds; ok = $ok }
}
$adapters = @(Get-NetAdapter -ErrorAction SilentlyContinue | Where-Object { $_.Status -eq 'Up' } | Select-Object Name, InterfaceDescription, LinkSpeed, MediaType, InterfaceIndex)
$tcp = Get-NetTCPSetting -SettingName Internet -ErrorAction SilentlyContinue | Select-Object AutoTuningLevelLocal, CongestionProvider, EcnCapability
$tcpGlobal = (netsh int tcp show global) -join [char]10
$wifiText = (netsh wlan show interfaces) -join [char]10
$nagle = @()
$ifKeys = @(Get-ChildItem 'HKLM:\\SYSTEM\\CurrentControlSet\\Services\\Tcpip\\Parameters\\Interfaces' -ErrorAction SilentlyContinue)
foreach ($ifk in $ifKeys) {
  $v = Get-ItemProperty -LiteralPath $ifk.PSPath -ErrorAction SilentlyContinue
  if ($null -ne $v.TcpAckFrequency -or $null -ne $v.TCPNoDelay) {
    $nagle += [pscustomobject]@{ guid = $ifk.PSChildName; ack = $v.TcpAckFrequency; nodelay = $v.TCPNoDelay }
  }
}
$power = @()
$upAdapters = @(Get-NetAdapter -ErrorAction SilentlyContinue | Where-Object { $_.Status -eq 'Up' })
foreach ($na in $upAdapters) {
  $pm = Get-NetAdapterPowerManagement -Name $na.Name -ErrorAction SilentlyContinue
  if ($pm) { $power += [pscustomobject]@{ name = $na.Name; allowOff = $pm.DeviceSleepOnDisconnect; wakeMagic = $pm.WakeOnMagicPacket } }
}
[pscustomobject]@{
  gateway = $gw; defIfIndex = $defIfIndex; defIfName = $defIfName
  pings = $pings; dns = $dns; adapters = $adapters; tcp = $tcp
  tcpGlobal = $tcpGlobal; wifi = $wifiText; nagle = $nagle; power = $power
} | ConvertTo-Json -Compress -Depth 6`;

    const raw = (await psJson(script, 90000)) || {};
    const pings = arr(raw.pings);
    const dns = arr(raw.dns);
    const adapters = arr(raw.adapters);
    const wifi = parseWifi(raw.wifi);
    const gw = pings.find((p) => p.target && raw.gateway && p.target === raw.gateway);
    const cf = pings.find((p) => p.target === '1.1.1.1');
    const google = pings.find((p) => p.target === '8.8.8.8');
    const autotuning = raw.tcp ? String(raw.tcp.AutoTuningLevelLocal || '') : '';

    const findings = [];
    const add = (level, title, detail, fix, fixLabel) => findings.push({ level, title, detail, fix: fix || null, fixLabel: fixLabel || '' });

    if (!wifi.ssid && !wifi.state) {
      add('info', 'Không đọc được chi tiết Wi-Fi', 'Windows chặn đọc SSID/sóng/kênh khi DEXS chạy không có quyền admin hoặc Location đang tắt. Bật Settings → Privacy & security → Location và chạy DEXS với quyền admin để thấy đủ thông số.', null);
    }
    if (wifi.state && /disconnected/i.test(wifi.state)) {
      add('bad', 'Wi-Fi đang ngắt kết nối', 'Adapter không có liên kết. Kiểm tra router hoặc chuyển sang cáp mạng.', null);
    }
    if (gw && (gw.loss > 0 || (gw.avg != null && gw.avg > 8))) {
      add('bad', 'Độ trễ tới router cao',
        `Ping gateway ${raw.gateway}: mất ${gw.loss}%, trung bình ${gw.avg ?? '—'} ms. Đây là lỗi Wi-Fi/router, không phải nhà mạng.`,
        'adapter-power', 'Tắt tiết kiệm điện adapter');
    }
    if (cf && cf.loss > 0) {
      add('bad', 'Mất gói tới internet', `Ping 1.1.1.1 mất ${cf.loss}% gói. Kiểm tra dây mạng, router hoặc gọi nhà mạng.`, 'flush-dns', 'Xả cache DNS');
    }
    if (cf && cf.avg != null && cf.avg > 80) {
      add('warn', 'Ping internet cao', `Trung bình ${cf.avg} ms tới 1.1.1.1. Trong game, ping này cộng thêm vào ping server.`, null);
    }
    const slowDns = dns.filter((d) => !d.ok || d.ms > 120);
    if (slowDns.length) {
      add('warn', 'DNS chậm hoặc lỗi',
        slowDns.map((d) => `${d.host}: ${d.ok ? d.ms + ' ms' : 'không phân giải được'}`).join(' · '),
        'dns-cloudflare', 'Đổi DNS sang Cloudflare');
    }
    if (autotuning && autotuning.toLowerCase() !== 'normal') {
      add('warn', 'TCP autotuning bị chỉnh', `AutoTuningLevelLocal = ${autotuning}. Windows đang giới hạn cửa sổ nhận, làm giảm thông lượng.`, 'autotuning', 'Đặt autotuning = normal');
    }
    if (wifi.signal && Number(wifi.signal) < 65) {
      add(Number(wifi.signal) < 45 ? 'bad' : 'warn', 'Sóng Wi-Fi yếu',
        `Tín hiệu ${wifi.signal}% · kênh ${wifi.channel || '?'} · ${wifi.radio || '?'} · nhận ${wifi.receiveRate || '?'} Mbps. Ngồi gần router hơn hoặc dùng kênh 5 GHz.`,
        'adapter-power', 'Tắt tiết kiệm điện adapter');
    }
    if (wifi.channel && Number(wifi.channel) <= 14 && wifi.radio && /802\.11/.test(wifi.radio)) {
      add('warn', 'Đang dùng băng tần 2.4 GHz', `Kênh ${wifi.channel}. 2.4 GHz xuyên tường tốt nhưng nhiễu và trễ hơn 5 GHz — chuyển router sang 5 GHz nếu máy ở gần.`, null);
    }
    const pm = arr(raw.power)[0];
    if (pm && pm.allowOff) {
      add('warn', 'Adapter mạng được phép tắt để tiết kiệm điện', `${pm.name}: Windows có thể tắt card khi rảnh, gây spike ping.`, 'adapter-power', 'Tắt tiết kiệm điện adapter');
    }
    if (!arr(raw.nagle).length) {
      add('info', 'Nagle chưa tắt', 'Windows đang gộp gói tin nhỏ. Tắt Nagle giảm ping vài ms nhưng tăng lưu lượng gói.', 'nagle-off', 'Tắt Nagle cho game');
    }

    const penalty = findings.reduce((s, f) => s + (f.level === 'bad' ? 22 : f.level === 'warn' ? 9 : 0), 0);
    const score = Math.max(0, Math.min(100, 100 - penalty));

    return {
      status: 200,
      body: {
        ok: true,
        score,
        gateway: raw.gateway || '',
        defaultIf: { index: Number(raw.defIfIndex) || 0, name: raw.defIfName || '' },
        pings,
        dns,
        adapters,
        wifi,
        tcp: raw.tcp || null,
        tcpGlobal: raw.tcpGlobal || '',
        nagle: arr(raw.nagle),
        findings,
        wifiTool: {
          name: 'Wifinian',
          repo: 'https://github.com/emoacht/Wifinian',
          stars: 311,
          license: 'MIT',
          language: 'C#',
          why: 'Công cụ Windows mã nguồn mở, còn cập nhật (07/2025): tự chuyển sang AP khỏe nhất, ép kết nối lại khi sóng yếu — đúng loại lag Wi-Fi mà phần mềm không sửa được.',
          note: 'Không chọn các repo nhiều sao hơn như bettercap/aircrack-ng vì chúng là công cụ tấn công Wi-Fi, cần card monitor mode và không giúp giảm lag.'
        }
      }
    };
  }

  async function networkFix(body) {
    const fix = String(body.fix || '');
    const ifIndex = Number(body.interfaceIndex) || 0;
    const admin = await isAdmin();

    if (fix === 'dns-cloudflare' || fix === 'dns-auto') {
      if (!admin) return adminGate();
      if (!ifIndex) return { status: 400, body: { ok: false, error: 'Thiếu interfaceIndex của adapter đang dùng.' } };
      const store = await readJson(NET_STORE, { dns: {} });
      const current = await psJson(`ConvertTo-Json -InputObject @(Get-DnsClientServerAddress -InterfaceIndex ${ifIndex} -AddressFamily IPv4 -ErrorAction SilentlyContinue | Select-Object -ExpandProperty ServerAddresses) -Compress`);
      if (!store.dns[ifIndex]) store.dns[ifIndex] = { at: new Date().toISOString(), servers: arr(current) };
      await writeJson(NET_STORE, store);

      const script = fix === 'dns-auto'
        ? `Set-DnsClientServerAddress -InterfaceIndex ${ifIndex} -ResetServerAddresses -ErrorAction Stop; Clear-DnsClientCache`
        : `Set-DnsClientServerAddress -InterfaceIndex ${ifIndex} -ServerAddresses ('1.1.1.1','1.0.0.1') -ErrorAction Stop; Clear-DnsClientCache`;
      await ps(script, 60000);
      await appendLog({ action: 'network-fix', fix, ifIndex, ok: true });
      return {
        status: 200,
        body: {
          ok: true,
          message: fix === 'dns-auto'
            ? 'Đã trả DNS về DHCP của router.'
            : 'Đã đổi DNS adapter sang 1.1.1.1 / 1.0.0.1 và xả cache.',
          revert: fix === 'dns-cloudflare' ? 'dns-auto' : null
        }
      };
    }

    if (fix === 'flush-dns') {
      await ps('ipconfig /flushdns | Out-Null; Clear-DnsClientCache', 60000);
      return { status: 200, body: { ok: true, message: 'Đã xả cache DNS.' } };
    }

    if (fix === 'autotuning') {
      if (!admin) return adminGate();
      const out = await ps("netsh int tcp set global autotuninglevel=normal 2>&1", 60000);
      await appendLog({ action: 'network-fix', fix, ok: true });
      return { status: 200, body: { ok: true, message: 'Đã đặt TCP autotuning = normal.', output: String(out || '').trim() } };
    }

    if (fix === 'nagle-off' || fix === 'nagle-on') {
      if (!admin) return adminGate();
      const store = await readJson(NET_STORE, { nagle: {} });
      const base = 'HKLM:\\SYSTEM\\CurrentControlSet\\Services\\Tcpip\\Parameters\\Interfaces';
      if (fix === 'nagle-off') {
        const script = `
$base = '${base}'
$out = @()
Get-ChildItem $base -ErrorAction SilentlyContinue | ForEach-Object {
  $guid = $_.PSChildName
  $v = Get-ItemProperty -LiteralPath $_.PSPath -ErrorAction SilentlyContinue
  $out += [pscustomobject]@{ guid = $guid; ack = $v.TcpAckFrequency; nodelay = $v.TCPNoDelay }
  Set-ItemProperty -LiteralPath $_.PSPath -Name 'TcpAckFrequency' -Value 1 -Type DWord -ErrorAction SilentlyContinue
  Set-ItemProperty -LiteralPath $_.PSPath -Name 'TCPNoDelay' -Value 1 -Type DWord -ErrorAction SilentlyContinue
}
ConvertTo-Json -InputObject @($out) -Compress -Depth 4`;
        const snap = arr(await psJson(script, 60000));
        store.nagle = { at: new Date().toISOString(), items: snap };
        await writeJson(NET_STORE, store);
        await appendLog({ action: 'network-fix', fix, ok: true, interfaces: snap.length });
        return {
          status: 200,
          body: {
            ok: true,
            message: `Đã tắt Nagle trên ${snap.length} interface. Cần khởi động lại Windows để có hiệu lực hoàn toàn.`,
            revert: 'nagle-on'
          }
        };
      }

      const items = arr(store.nagle && store.nagle.items);
      if (!items.length) return { status: 400, body: { ok: false, error: 'Không có bản lưu Nagle để hoàn tác.' } };
      const lines = [];
      items.forEach((it) => {
        const p = `${base}\\${it.guid}`;
        if (it.ack == null) lines.push(`Remove-ItemProperty -LiteralPath '${psq(p)}' -Name 'TcpAckFrequency' -ErrorAction SilentlyContinue`);
        else lines.push(`Set-ItemProperty -LiteralPath '${psq(p)}' -Name 'TcpAckFrequency' -Value ${Number(it.ack)} -Type DWord -ErrorAction SilentlyContinue`);
        if (it.nodelay == null) lines.push(`Remove-ItemProperty -LiteralPath '${psq(p)}' -Name 'TCPNoDelay' -ErrorAction SilentlyContinue`);
        else lines.push(`Set-ItemProperty -LiteralPath '${psq(p)}' -Name 'TCPNoDelay' -Value ${Number(it.nodelay)} -Type DWord -ErrorAction SilentlyContinue`);
      });
      await ps(lines.join('\n'), 60000);
      await writeJson(NET_STORE, { ...store, nagle: {} });
      return { status: 200, body: { ok: true, message: 'Đã khôi phục giá trị Nagle cũ. Khởi động lại để áp dụng.' } };
    }

    if (fix === 'adapter-power') {
      if (!admin) return adminGate();
      const name = String(body.adapterName || '').trim();
      if (!name) return { status: 400, body: { ok: false, error: 'Thiếu tên adapter.' } };
      await ps(`Disable-NetAdapterPowerManagement -Name '${psq(name)}' -ErrorAction Stop`, 60000);
      await appendLog({ action: 'network-fix', fix, adapter: name, ok: true });
      return {
        status: 200,
        body: { ok: true, message: `Đã tắt quản lý nguồn cho ${name}. Windows không còn tắt card khi rảnh.`, revert: 'Bật lại trong Device Manager → adapter → Power Management.' }
      };
    }

    if (fix === 'throttling-off') {
      return applyTweak('network-throttling-off');
    }

    if (fix === 'reset-winsock') {
      if (!admin) return adminGate();
      await ps('netsh winsock reset | Out-Null', 60000);
      return {
        status: 200,
        body: {
          ok: true,
          message: 'Đã reset Winsock. CẦN khởi động lại Windows trước khi mạng hoạt động bình thường trở lại.',
          restart: true
        }
      };
    }

    return { status: 400, body: { ok: false, error: 'Không có fix ' + fix } };
  }

  /* ------------------------------------------------------------------ *
   * Chrome — read the real process split, extension load, cache; fix only
   * the parts that are safe to touch.
   * ------------------------------------------------------------------ */

  async function chromeScan() {
    const local = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    const userData = path.join(local, 'Google', 'Chrome', 'User Data');
    const installed = fs.existsSync(userData);
    if (!installed) {
      return { status: 200, body: { ok: true, installed: false, message: 'Không thấy Chrome trên máy này.' } };
    }

    const procScript = `Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" -ErrorAction SilentlyContinue | Select-Object ProcessId, ParentProcessId, CommandLine, WorkingSetSize | ConvertTo-Json -Compress -Depth 4`;
    const procs = arr(await psJson(procScript, 60000));

    const groups = { browser: [], renderer: [], gpu: [], utility: [], crashpad: [], other: [] };
    procs.forEach((p) => {
      const cmd = String(p.CommandLine || '');
      const type = (cmd.match(/--type=([a-z-]+)/i) || [])[1] || 'browser';
      const key = type === 'gpu-process' ? 'gpu' : type === 'renderer' ? 'renderer' : type === 'utility' ? 'utility' : type === 'crashpad-handler' ? 'crashpad' : type === 'browser' || !type ? 'browser' : 'other';
      groups[key].push({ pid: p.ProcessId, mb: Math.round((p.WorkingSetSize || 0) / 1048576), cmd });
    });
    const sum = (list) => list.reduce((s, x) => s + x.mb, 0);
    const memory = {
      browser: sum(groups.browser), renderer: sum(groups.renderer), gpu: sum(groups.gpu),
      utility: sum(groups.utility), crashpad: sum(groups.crashpad), other: sum(groups.other),
      total: sum(procs.map((p) => ({ mb: Math.round((p.WorkingSetSize || 0) / 1048576) })))
    };

    const profiles = [];
    try {
      const ls = JSON.parse(await fs.promises.readFile(path.join(userData, 'Local State'), 'utf8'));
      const cache = (ls.profile && ls.profile.info_cache) || {};
      Object.keys(cache).forEach((dir) => profiles.push({ dir, name: cache[dir].name || dir }));
      const bg = ls.background_mode && typeof ls.background_mode.enabled === 'boolean' ? ls.background_mode.enabled : null;
      const boost = ls.startup_boost && typeof ls.startup_boost.enabled === 'boolean' ? ls.startup_boost.enabled : null;
      profiles.forEach((p) => { p.backgroundMode = bg; p.startupBoost = boost; });
    } catch { }

    if (!profiles.length) {
      profiles.push({ dir: 'Default', name: 'Default' });
    }

    const extensions = [];
    const cacheDirs = [];
    for (const p of profiles) {
      const dir = path.join(userData, p.dir);
      cacheDirs.push(path.join(dir, 'Cache'), path.join(dir, 'Code Cache'), path.join(dir, 'GPUCache'), path.join(dir, 'Service Worker', 'CacheStorage'));
      try {
        const prefs = JSON.parse(await fs.promises.readFile(path.join(dir, 'Preferences'), 'utf8'));
        const settings = (prefs.extensions && prefs.extensions.settings) || {};
        Object.keys(settings).forEach((id) => {
          const e = settings[id] || {};
          const m = e.manifest || {};
          const perms = arr(m.permissions).concat(arr(m.optional_permissions)).map(String);
          const enabled = e.state === 1 || e.state === undefined;
          extensions.push({
            id,
            profile: p.name,
            name: m.name || id,
            version: m.version || '',
            enabled,
            background: !!(m.background || perms.some((x) => /background|alarms|offscreen/i.test(x))),
            permissions: perms.slice(0, 8)
          });
        });
      } catch { }
    }
    cacheDirs.push(path.join(userData, 'ShaderCache'), path.join(userData, 'GrShaderCache'));

    const cacheList = cacheDirs.filter((d) => {
      try { return fs.statSync(d).isDirectory(); } catch { return false; }
    });
    let cacheBytes = 0;
    if (cacheList.length) {
      const lit = cacheList.map((d) => `'${psq(d)}'`).join(',');
      const rows = arr(await psJson(`
$out = @()
foreach ($p in @(${lit})) {
  if (Test-Path -LiteralPath $p) {
    $s = (Get-ChildItem -LiteralPath $p -Recurse -Force -File -ErrorAction SilentlyContinue | Measure-Object -Property Length -Sum).Sum
    if ($s) { $out += [pscustomobject]@{ path = $p; mb = [math]::Round($s / 1MB, 1) } }
  }
}
ConvertTo-Json -InputObject @($out) -Compress -Depth 3`, 120000));
      cacheBytes = rows.reduce((s, r) => s + (Number(r.mb) || 0), 0);
    }

    let policy = {};
    try {
      const pol = await psJson(`Get-ItemProperty 'HKCU:\\Software\\Policies\\Google\\Chrome' -ErrorAction SilentlyContinue | Select-Object BackgroundModeEnabled, StartupBoostEnabled, HardwareAccelerationModeEnabled | ConvertTo-Json -Compress`, 30000);
      policy = pol || {};
    } catch { }

    const enabledExt = extensions.filter((e) => e.enabled);
    const heavyExt = enabledExt.filter((e) => e.background);

    const findings = [];
    const add = (level, title, detail, fix, fixLabel) => findings.push({ level, title, detail, fix: fix || null, fixLabel: fixLabel || '' });

    if (memory.total > 1800) {
      add('warn', 'Chrome đang chiếm nhiều RAM', `${memory.total} MB tổng, trong đó ${memory.renderer} MB ở ${groups.renderer.length} renderer. Đóng bớt tab không dùng hoặc bật "Memory Saver".`, 'trim', 'Giải phóng working set');
    }
    if (memory.gpu > 900) {
      add('warn', 'Tiến trình GPU ngốn bộ nhớ', `${memory.gpu} MB. Thường do nhiều tab video/3D hoặc tăng tốc phần cứng gặp driver lỗi.`, null);
    }
    if (cacheBytes > 1200) {
      add('warn', 'Cache Chrome phình to', `${Math.round(cacheBytes)} MB cache/Code Cache/GPUCache. Xoá an toàn, chỉ mất cache tải lại trang.`, 'clear-cache', 'Xoá cache (đóng Chrome trước)');
    }
    if (enabledExt.length > 15) {
      add('warn', 'Nhiều extension đang bật', `${enabledExt.length} extension, ${heavyExt.length} có quyền chạy nền. Mỗi extension nền là một process/worker thường trực.`, null);
    }
    if (policy.BackgroundModeEnabled === 1 || profiles[0].backgroundMode === true) {
      add('warn', 'Chrome chạy nền sau khi đóng', 'Background mode giữ process Chrome sống để nhận thông báo — chiếm RAM cả khi bạn không dùng.', 'background-off', 'Tắt chạy nền');
    }
    if (policy.StartupBoostEnabled === 1 || profiles[0].startupBoost === true) {
      add('info', 'Startup boost đang bật', 'Chrome khởi động sẵn process nền khi mở máy để mở nhanh hơn, đổi lại RAM bị giữ trước.', 'boost-off', 'Tắt startup boost');
    }
    if (groups.renderer.length > 20) {
      add('warn', 'Quá nhiều renderer', `${groups.renderer.length} renderer — mỗi tab/tiện ích là một process. Treo máy thường do tổng số process, không phải một tab cụ thể.`, null);
    }

    return {
      status: 200,
      body: {
        ok: true,
        installed: true,
        running: procs.length > 0,
        processCount: procs.length,
        groups: { browser: groups.browser.length, renderer: groups.renderer.length, gpu: groups.gpu.length, utility: groups.utility.length, crashpad: groups.crashpad.length, other: groups.other.length },
        memory,
        profiles: profiles.map((p) => ({ dir: p.dir, name: p.name })),
        extensions: enabledExt.sort((a, b) => Number(b.background) - Number(a.background)).slice(0, 30),
        extensionSummary: { enabled: enabledExt.length, disabled: extensions.length - enabledExt.length, background: heavyExt.length },
        cacheMB: Math.round(cacheBytes),
        policy,
        findings
      }
    };
  }

  async function chromeFix(body) {
    const action = String(body.action || '');
    const local = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    const userData = path.join(local, 'Google', 'Chrome', 'User Data');

    const chromeCount = async () => {
      const n = await psJson(`@(Get-Process chrome -ErrorAction SilentlyContinue).Count | ConvertTo-Json -Compress`, 20000);
      return Number(n) || 0;
    };

    if (action === 'background-off') {
      await ps(`New-Item -Path 'HKCU:\\Software\\Policies\\Google\\Chrome' -Force | Out-Null; Set-ItemProperty -Path 'HKCU:\\Software\\Policies\\Google\\Chrome' -Name 'BackgroundModeEnabled' -Value 0 -Type DWord`, 30000);
      return { status: 200, body: { ok: true, message: 'Đã tắt background mode bằng policy người dùng. Mở lại Chrome để áp dụng.', revert: 'Đặt BackgroundModeEnabled=1 hoặc xoá giá trị.' } };
    }

    if (action === 'boost-off') {
      await ps(`New-Item -Path 'HKCU:\\Software\\Policies\\Google\\Chrome' -Force | Out-Null; Set-ItemProperty -Path 'HKCU:\\Software\\Policies\\Google\\Chrome' -Name 'StartupBoostEnabled' -Value 0 -Type DWord`, 30000);
      return { status: 200, body: { ok: true, message: 'Đã tắt startup boost. Chrome không còn nạp sẵn process khi khởi động Windows.' } };
    }

    if (action === 'clear-cache') {
      if (!fs.existsSync(userData)) return { status: 400, body: { ok: false, error: 'Không thấy thư mục dữ liệu Chrome.' } };
      const running = await chromeCount();
      if (running > 0) {
        return { status: 409, body: { ok: false, error: `Chrome đang chạy (${running} process). Đóng hẳn Chrome rồi thử lại — tệp cache đang bị khoá.` } };
      }
      const script = `
$targets = @()
$profileDirs = @(Get-ChildItem '${psq(userData)}' -Directory -ErrorAction SilentlyContinue | Where-Object { $_.Name -eq 'Default' -or $_.Name -like 'Profile *' })
foreach ($pd in $profileDirs) {
  $d = $pd.FullName
  $targets += (Join-Path $d 'Cache'), (Join-Path $d 'Code Cache'), (Join-Path $d 'GPUCache'), (Join-Path $d 'Service Worker\\CacheStorage')
}
$targets += (Join-Path '${psq(userData)}' 'ShaderCache'), (Join-Path '${psq(userData)}' 'GrShaderCache')
$freed = 0
foreach ($t in $targets) {
  if (Test-Path -LiteralPath $t) {
    $s = (Get-ChildItem -LiteralPath $t -Recurse -Force -File -ErrorAction SilentlyContinue | Measure-Object -Property Length -Sum).Sum
    if ($s) { $freed += $s }
    Remove-Item -LiteralPath $t -Recurse -Force -ErrorAction SilentlyContinue
  }
}
[pscustomobject]@{ freedMB = [math]::Round($freed / 1MB, 1) } | ConvertTo-Json -Compress`;
      const out = (await psJson(script, 180000)) || {};
      await appendLog({ action: 'chrome-fix', action2: 'clear-cache', freedMB: out.freedMB, ok: true });
      return { status: 200, body: { ok: true, freedMB: out.freedMB || 0, message: `Đã xoá cache, giải phóng ${out.freedMB || 0} MB. Cookie và mật khẩu không bị đụng.` } };
    }

    if (action === 'trim') {
      const script = `
$p = @(Get-Process chrome -ErrorAction SilentlyContinue)
$before = 0; foreach ($x in $p) { $before += $x.WorkingSet64 }
foreach ($x in $p) { try { [void]$x.MinWorkingSet } catch { }; try { $x.EmptyWorkingSet() | Out-Null } catch { } }
$after = 0; foreach ($x in $p) { $after += $x.WorkingSet64 }
[pscustomobject]@{ count = $p.Count; freedMB = [math]::Round(($before - $after) / 1MB) } | ConvertTo-Json -Compress`;
      const out = (await psJson(script, 30000)) || {};
      return { status: 200, body: { ok: true, ...out, message: `Đã giải phóng ${out.freedMB || 0} MB working set của ${out.count || 0} process Chrome. Tab vẫn còn, chỉ bị đẩy ra pagefile và nạp lại khi dùng.` } };
    }

    return { status: 400, body: { ok: false, error: 'Không có action ' + action } };
  }

  /* ------------------------------------------------------------------ *
   * Riot pre-flight — measure what actually causes stutter before touching
   * anything. Vanguard and Riot processes are never killed.
   * ------------------------------------------------------------------ */

  function findValorantExe() {
    const candidates = [
      'D:\\Riot Games\\VALORANT\\live\\ShooterGame\\Binaries\\Win64\\VALORANT-Win64-Shipping.exe',
      'C:\\Riot Games\\VALORANT\\live\\ShooterGame\\Binaries\\Win64\\VALORANT-Win64-Shipping.exe',
      'D:\\Riot Games\\VALORANT\\live\\ShooterGame\\Binaries\\Win64\\VALORANT.exe',
      'C:\\Riot Games\\VALORANT\\live\\ShooterGame\\Binaries\\Win64\\VALORANT.exe'
    ];
    for (const c of candidates) {
      try { if (fs.existsSync(c)) return c; } catch { }
    }
    return '';
  }

  function readValorantSettings() {
    const local = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    const root = path.join(local, 'VALORANT', 'Saved', 'Config');
    const out = [];
    let ids = [];
    try { ids = fs.readdirSync(root); } catch { return out; }
    for (const id of ids) {
      const file = path.join(root, id, 'Windows', 'GameUserSettings.ini');
      try {
        const text = fs.readFileSync(file, 'utf8');
        const val = (k) => {
          const m = text.match(new RegExp('^' + k + '=(.*)$', 'm'));
          return m ? m[1].trim() : '';
        };
        out.push({
          account: id,
          file,
          fullscreenMode: val('FullscreenMode'),
          resolution: val('ResolutionSizeX') && val('ResolutionSizeY') ? val('ResolutionSizeX') + 'x' + val('ResolutionSizeY') : '',
          frameRateLimit: val('FrameRateLimit'),
          vsync: val('bUseVSync'),
          dynamicRes: val('bUseDynamicResolution')
        });
      } catch { }
    }
    return out;
  }

  async function riotPreflight() {
    const script = `
$procs = @(Get-Process -Name 'VALORANT-Win64-Shipping','valorant','RiotClientServices','vgtray' -ErrorAction SilentlyContinue | Select-Object Id, ProcessName, Path, @{ n = 'Priority'; e = { [string]$_.PriorityClass } })
$vgc = Get-Service -Name 'vgc' -ErrorAction SilentlyContinue | Select-Object Name, Status, StartType
$vgk = Get-Service -Name 'vgk' -ErrorAction SilentlyContinue | Select-Object Name, Status, StartType
$gpuEntries = @()
$gpuPref = Get-ItemProperty 'HKCU:\\Software\\Microsoft\\DirectX\\UserGpuPreferences' -ErrorAction SilentlyContinue
if ($gpuPref) {
  $props = @($gpuPref.PSObject.Properties | Where-Object { $_.Name -like '*VALORANT*' })
  foreach ($prop in $props) { $gpuEntries += [pscustomobject]@{ exe = $prop.Name; value = [string]$prop.Value } }
}
$fse = Get-ItemProperty 'HKCU:\\System\\GameConfigStore' -ErrorAction SilentlyContinue | Select-Object GameDVR_FSEBehaviorMode, GameDVR_HonorUserFSEBehaviorMode, GameDVR_EFSEFeatureFlags
$power = ((powercfg /getactivescheme) -join ' ').Trim()
$hags = (Get-ItemProperty 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\GraphicsDrivers' -Name HwSchMode -ErrorAction SilentlyContinue).HwSchMode
$gameBar = Get-ItemProperty 'HKCU:\\Software\\Microsoft\\GameBar' -ErrorAction SilentlyContinue | Select-Object AutoGameModeEnabled
$mmcss = Get-ItemProperty 'HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Multimedia\\SystemProfile\\Tasks\\Games' -ErrorAction SilentlyContinue | Select-Object 'GPU Priority','Priority','Scheduling Category','SFIO Priority'
$throttle = (Get-ItemProperty 'HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Multimedia\\SystemProfile' -Name NetworkThrottlingIndex -ErrorAction SilentlyContinue).NetworkThrottlingIndex
$overlayNames = @('Discord','overwolf','Overwolf','RTSS','MSIAfterburner','Medal','NVIDIA Share','nvsphelper64')
$overlays = @(Get-Process -ErrorAction SilentlyContinue | Where-Object { $overlayNames -contains $_.ProcessName } | Select-Object ProcessName, Id)
function TcpMs([string]$h, [int]$p) {
  $c = New-Object System.Net.Sockets.TcpClient
  try {
    $sw = [Diagnostics.Stopwatch]::StartNew()
    $ar = $c.BeginConnect($h, $p, $null, $null)
    if (-not $ar.AsyncWaitHandle.WaitOne(1500)) { return -1 }
    $c.EndConnect($ar)
    $sw.Stop()
    return [int]$sw.ElapsedMilliseconds
  } catch { return -1 } finally { $c.Close() }
}
$os = Get-CimInstance Win32_OperatingSystem
[pscustomobject]@{
  processes = $procs; vgc = $vgc; vgk = $vgk; gpuPref = $gpuEntries; fse = $fse; power = $power
  hags = $hags; gameBar = $gameBar; mmcss = $mmcss; throttle = $throttle; overlays = $overlays
  authMs = (TcpMs 'auth.riotgames.com' 443); cdnMs = (TcpMs 'download.riotgames.com' 443)
  ramTotalMB = [math]::Round($os.TotalVisibleMemorySize / 1024); ramFreeMB = [math]::Round($os.FreePhysicalMemory / 1024)
} | ConvertTo-Json -Compress -Depth 6`;

    const raw = (await psJson(script, 90000)) || {};
    const processes = arr(raw.processes);
    const valorant = processes.find((p) => /VALORANT/i.test(p.ProcessName));
    const fse = raw.fse || {};
    const mmcss = raw.mmcss || {};
    const settings = readValorantSettings();
    const exe = (valorant && valorant.Path) || findValorantExe();

    const findings = [];
    const add = (level, title, detail, fix, fixLabel) => findings.push({ level, title, detail, fix: fix || null, fixLabel: fixLabel || '' });

    if (!raw.vgc || String(raw.vgc.Status) !== 'Running') {
      add('bad', 'Vanguard (vgc) không chạy', 'Không có Vanguard, VALORANT sẽ không vào được trận. DEXS không bao giờ tắt dịch vụ này.', 'start-vanguard', 'Khởi động Vanguard');
    }
    if (!/High performance|Cao/.test(String(raw.power || ''))) {
      add('warn', 'Power plan không phải High performance', `${raw.power || 'Không đọc được'}. CPU có thể hạ xung khi chơi, gây khựng.`, 'power-high', 'Đặt High performance');
    }
    if (!arr(raw.gpuPref).length && exe) {
      add('warn', 'Chưa gán GPU rời cho VALORANT', 'Windows có thể chạy game bằng GPU tích hợp trên laptop 2 GPU.', 'gpu-pref', 'Gán High performance');
    }
    if (Number(fse.GameDVR_FSEBehaviorMode) !== 2) {
      add('warn', 'Fullscreen optimization đang bật', 'Windows chèn lớp tối ưu fullscreen, đôi khi gây stutter và alt-tab chậm.', 'fse-off', 'Tắt fullscreen optimization');
    }
    if (Number(raw.hags) !== 2) {
      add('info', 'Hardware GPU Scheduling đang tắt', 'Bật HAGS giảm latency khung hình trên GPU mới; cần khởi động lại.', 'tweak:gpu-scheduling', 'Bật HAGS');
    }
    if (!raw.gameBar || Number(raw.gameBar.AutoGameModeEnabled) !== 1) {
      add('info', 'Game Mode chưa bật', 'Windows chưa dồn tài nguyên cho game foreground.', 'tweak:game-mode', 'Bật Game Mode');
    }
    if (arr(raw.overlays).length) {
      add('warn', 'Overlay đang chạy', arr(raw.overlays).map((o) => o.ProcessName).join(', ') + ' chèn lớp vẽ lên game, tốn GPU và có thể xung đột Vanguard.', 'close-overlays', 'Đóng overlay');
    }
    if (Number(mmcss.Priority) < 6) {
      add('info', 'MMCSS chưa ưu tiên game', `Priority=${mmcss.Priority ?? 'mặc định'}, Scheduling=${mmcss['Scheduling Category'] ?? '—'}.`, 'tweak:mmcss-games', 'Ưu tiên MMCSS cho game');
    }
    if (raw.throttle !== -1 && raw.throttle !== 4294967295) {
      add('info', 'Network throttling đang bật', `NetworkThrottlingIndex=${raw.throttle ?? 'mặc định'} — Windows bóp băng thông nền khi chơi.`, 'tweak:network-throttling-off', 'Bỏ giới hạn mạng nền');
    }
    if (raw.authMs > 0 && raw.authMs > 150) {
      add('warn', 'Kết nối tới Riot chậm', `TCP tới auth.riotgames.com mất ${raw.authMs} ms. Xem mục Mạng để chẩn đoán thêm.`, null);
    }
    if (raw.ramFreeMB && raw.ramFreeMB < 1500) {
      add('warn', 'RAM trống thấp', `Còn ${raw.ramFreeMB} MB / ${raw.ramTotalMB} MB. VALORANT cần dư RAM để nạp map, ít RAM gây khựng khi vào trận.`, null);
    }
    settings.forEach((s) => {
      if (s.fullscreenMode && s.fullscreenMode !== '0') {
        add('warn', 'VALORANT không ở Fullscreen', `FullscreenMode=${s.fullscreenMode} (0 = fullscreen). Windowed/borderless thêm độ trễ và stutter.`, null);
      }
      if (s.vsync && s.vsync.toLowerCase() === 'true') {
        add('warn', 'VSync đang bật', 'VSync khoá FPS theo màn hình và thêm input lag. Tắt trong game nếu bạn muốn phản hồi nhanh hơn.', null);
      }
      if (s.frameRateLimit === '0' || Number(s.frameRateLimit) > 300) {
        add('info', 'FPS không giới hạn', `FrameRateLimit=${s.frameRateLimit || '0'}. Giới hạn quanh 2× tần số quét giúp frame time ổn định và giảm nhiệt.`, null);
      }
    });

    return {
      status: 200,
      body: {
        ok: true,
        running: !!valorant,
        valorantExe: exe,
        processes,
        vanguard: raw.vgc || null,
        vgk: raw.vgk || null,
        gpuPref: arr(raw.gpuPref),
        fse,
        power: raw.power || '',
        hags: raw.hags ?? null,
        gameBar: raw.gameBar || null,
        mmcss,
        throttle: raw.throttle ?? null,
        overlays: arr(raw.overlays),
        authMs: raw.authMs ?? null,
        cdnMs: raw.cdnMs ?? null,
        ram: { totalMB: raw.ramTotalMB || 0, freeMB: raw.ramFreeMB || 0 },
        valorantSettings: settings,
        findings,
        protectedNote: 'DEXS không bao giờ tắt vgc, vgk, vgtray, RiotClientServices hay VALORANT.'
      }
    };
  }

  async function riotFix(body) {
    const action = String(body.action || '');
    if (action.startsWith('tweak:')) {
      return applyTweak(action.slice(6));
    }

    if (action === 'power-high') {
      if (!(await isAdmin())) return adminGate();
      await ps('powercfg /setactive SCHEME_MIN', 30000);
      return { status: 200, body: { ok: true, message: 'Đã đặt power plan High performance.' } };
    }

    if (action === 'start-vanguard') {
      if (!(await isAdmin())) return adminGate();
      const out = await ps(`Start-Service -Name 'vgc' -ErrorAction Stop; (Get-Service vgc).Status`, 60000);
      await appendLog({ action: 'riot-fix', fix: 'start-vanguard', ok: true });
      return { status: 200, body: { ok: true, message: 'Đã khởi động Vanguard.', status: String(out || '').trim() } };
    }

    if (action === 'gpu-pref') {
      const exe = String(body.exe || '') || findValorantExe();
      if (!exe) return { status: 400, body: { ok: false, error: 'Không tìm thấy VALORANT-Win64-Shipping.exe. Chạy game một lần rồi thử lại.' } };
      await ps(`New-Item -Path 'HKCU:\\Software\\Microsoft\\DirectX\\UserGpuPreferences' -Force | Out-Null; Set-ItemProperty -Path 'HKCU:\\Software\\Microsoft\\DirectX\\UserGpuPreferences' -Name '${psq(exe)}' -Value 'GpuPreference=2;' -Type String`, 30000);
      return { status: 200, body: { ok: true, message: 'Đã gán GPU hiệu năng cao cho ' + exe + '.' } };
    }

    if (action === 'fse-off') {
      const exe = String(body.exe || '') || findValorantExe();
      const lines = [
        `New-Item -Path 'HKCU:\\System\\GameConfigStore' -Force | Out-Null`,
        `Set-ItemProperty -Path 'HKCU:\\System\\GameConfigStore' -Name 'GameDVR_FSEBehaviorMode' -Value 2 -Type DWord`,
        `Set-ItemProperty -Path 'HKCU:\\System\\GameConfigStore' -Name 'GameDVR_HonorUserFSEBehaviorMode' -Value 1 -Type DWord`,
        `Set-ItemProperty -Path 'HKCU:\\System\\GameConfigStore' -Name 'GameDVR_EFSEFeatureFlags' -Value 0 -Type DWord`
      ];
      if (exe) {
        lines.push(`New-Item -Path 'HKCU:\\Software\\Microsoft\\Windows NT\\CurrentVersion\\AppCompatFlags\\Layers' -Force | Out-Null`);
        lines.push(`Set-ItemProperty -Path 'HKCU:\\Software\\Microsoft\\Windows NT\\CurrentVersion\\AppCompatFlags\\Layers' -Name '${psq(exe)}' -Value '~ DISABLEDXMAXIMIZEDWINDOWEDMODE' -Type String`);
      }
      await ps(lines.join('\n'), 30000);
      return { status: 200, body: { ok: true, message: 'Đã tắt fullscreen optimization cho game. Mở lại VALORANT để áp dụng.' } };
    }

    if (action === 'close-overlays') {
      const protectedNames = ['vgc', 'vgk', 'vgtray', 'riotclientservices', 'valorant', 'valorant-win64-shipping', 'vanguard'];
      const names = arr(body.names).map((n) => String(n)).filter((n) => n && !protectedNames.includes(n.toLowerCase()));
      if (!names.length) return { status: 400, body: { ok: false, error: 'Không có overlay hợp lệ để đóng.' } };
      const lit = names.map((n) => `'${psq(n)}'`).join(',');
      const out = await ps(`
$closed = @()
foreach ($n in @(${lit})) {
  $ps = @(Get-Process -Name $n -ErrorAction SilentlyContinue)
  foreach ($p in $ps) {
    try { $p.CloseMainWindow() | Out-Null } catch { }
    Start-Sleep -Milliseconds 120
    try { if (-not $p.HasExited) { Stop-Process -Id $p.Id -Force -ErrorAction Stop } } catch { }
    $closed += $n
  }
}
ConvertTo-Json -InputObject @($closed) -Compress`, 60000);
      return { status: 200, body: { ok: true, closed: arr(out), message: 'Đã đóng overlay: ' + names.join(', ') + '. Vanguard và Riot không bị đụng.' } };
    }

    if (action === 'priority-high') {
      const out = await ps(`
$p = Get-Process -Name 'VALORANT-Win64-Shipping','valorant' -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $p) { 'not-running' } else { try { $p.PriorityClass = 'High'; 'ok:' + $p.ProcessName } catch { 'err:' + $_.Exception.Message } }`, 30000);
      const text = String(out || '').trim();
      if (text === 'not-running') return { status: 400, body: { ok: false, error: 'VALORANT chưa chạy nên không đặt được priority.' } };
      return { status: 200, body: { ok: text.startsWith('ok'), message: text } };
    }

    return { status: 400, body: { ok: false, error: 'Không có action ' + action } };
  }

  /* ------------------------------------------------------------------ *
   * Router — server.js calls this before its own switch and only handles
   * the paths this module knows.
   * ------------------------------------------------------------------ */

  async function route(method, pathname, query, body) {
    const b = body || {};
    const q = query || new URLSearchParams();

    if (method === 'GET') {
      switch (pathname) {
        case '/api/tweaks': return { status: 200, body: await tweaksView() };
        case '/api/update': return { status: 200, body: await checkUpdate() };
        case '/api/footprint/search': return footprintSearch(q.get('q'));
        case '/api/network/scan': return networkScan();
        case '/api/chrome/scan': return chromeScan();
        case '/api/riot/preflight': return riotPreflight();
        default: return null;
      }
    }

    if (method === 'POST') {
      switch (pathname) {
        case '/api/tweaks/apply': return applyTweak(String(b.id || ''));
        case '/api/tweaks/undo': return undoTweak(String(b.id || ''));
        case '/api/tweaks/undo-all': return undoAllTweaks();

        case '/api/update/config': return saveUpdateConfig(b.url);
        case '/api/update/download': return downloadUpdate(b);
        case '/api/update/apply': return applyUpdate(b);

        case '/api/footprint/trace': return footprintTrace(b);
        case '/api/footprint/quarantine': return footprintQuarantine(b);
        case '/api/footprint/uninstall': return footprintUninstall(b);

        case '/api/network/fix': return networkFix(b);
        case '/api/chrome/fix': return chromeFix(b);
        case '/api/riot/fix': return riotFix(b);

        default: return null;
      }
    }

    return null;
  }

  return { route, APP_VERSION };
};
