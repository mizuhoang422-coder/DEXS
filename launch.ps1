# DEXS launcher — ASCII only (PowerShell 5.1 reads UTF-8 .ps1 without BOM as ANSI).
# Starts the Node backend hidden, waits for health, then opens a dedicated Chrome app window.

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location -LiteralPath $root

$dataDir = Join-Path $root 'data'
New-Item -ItemType Directory -Force -Path $dataDir | Out-Null
$outLog = Join-Path $dataDir 'server.log'
$errLog = Join-Path $dataDir 'server.err.log'
$runtimeFile = Join-Path $dataDir 'runtime.json'
$launchLog = Join-Path $dataDir 'launch.log'

function Write-Log([string]$text) {
  try { Add-Content -LiteralPath $launchLog -Value ((Get-Date).ToString('s') + '  ' + $text) -Encoding UTF8 } catch { }
}

function Write-Step([string]$text, [string]$color = 'DarkYellow') {
  Write-Host ('  ' + $text) -ForegroundColor $color
}

Write-Host ''
Write-Host '  DEXS  ///  Performance Suite' -ForegroundColor Yellow
Write-Host '  ------------------------------------' -ForegroundColor DarkYellow
Write-Host ''

# ---- elevation -----------------------------------------------------------
$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
Write-Log ("launch start; admin=" + $isAdmin + "; pid=" + $PID)
if (-not $isAdmin -and $env:DEXS_SKIP_ELEVATION -ne '1') {
  Write-Step 'Requesting administrator rights (one prompt)...' 'Gray'
  try {
    $self = $PSCommandPath
    Start-Process -FilePath 'powershell.exe' -Verb RunAs -WindowStyle Hidden -ArgumentList @(
      '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ('"' + $self + '"')
    )
    Write-Log 'elevated instance spawned; parent exiting'
    exit 0
  } catch {
    $msg = $_.Exception.Message
    Write-Step ('[!] Elevation failed: ' + $msg) 'Yellow'
    Write-Log ('elevation failed: ' + $msg)
  }
}

# ---- node ----------------------------------------------------------------
$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) {
  Write-Step '[x] Node.js not found. Install Node 18+ from nodejs.org, then run Start.bat again.' 'Red'
  Read-Host 'Press Enter to close'
  exit 1
}
$nodePath = $nodeCmd.Source

function Test-DexsPort([int]$p) {
  try {
    $r = Invoke-WebRequest -UseBasicParsing -Uri ("http://127.0.0.1:$p/api/health") -TimeoutSec 1
    return ($r.StatusCode -eq 200)
  } catch { return $false }
}

$port = $null
foreach ($p in 47821..47830) { if (Test-DexsPort $p) { $port = $p; break } }

if (-not $port) {
  Write-Step 'Starting backend...' 'Gray'
  Start-Process -FilePath $nodePath `
    -ArgumentList @('"' + (Join-Path $root 'server.js') + '"') `
    -WorkingDirectory $root -WindowStyle Hidden `
    -RedirectStandardOutput $outLog -RedirectStandardError $errLog | Out-Null

  for ($i = 0; $i -lt 80 -and -not $port; $i++) {
    Start-Sleep -Milliseconds 250
    foreach ($p in 47821..47830) { if (Test-DexsPort $p) { $port = $p; break } }
  }
}

if (-not $port) {
  Write-Step '[x] Backend did not answer on ports 47821-47830.' 'Red'
  if (Test-Path $errLog) {
    Write-Host ''
    Get-Content $errLog -Tail 20 | ForEach-Object { Write-Host ('    ' + $_) -ForegroundColor DarkRed }
  }
  Read-Host 'Press Enter to close'
  exit 1
}

if (Test-Path $runtimeFile) {
  try {
    $rt = Get-Content $runtimeFile -Raw | ConvertFrom-Json
    $mode = if ($rt.admin) { 'administrator' } else { 'read-only' }
    Write-Step ("Backend ready on 127.0.0.1:{0}  [{1}]" -f $port, $mode) 'Green'
  } catch { Write-Step ("Backend ready on 127.0.0.1:{0}" -f $port) 'Green' }
} else {
  Write-Step ("Backend ready on 127.0.0.1:{0}" -f $port) 'Green'
}

# Explicit view in the URL: a persistent Chrome profile can otherwise restore the
# last hash (e.g. #rescan) and skip the launch scan the app is supposed to show.
$url = "http://127.0.0.1:$port/#diagnose"

# ---- browser -------------------------------------------------------------
$browsers = @(
  (Join-Path $env:ProgramFiles 'Google\Chrome\Application\chrome.exe'),
  (Join-Path ${env:ProgramFiles(x86)} 'Google\Chrome\Application\chrome.exe'),
  (Join-Path $env:LOCALAPPDATA 'Google\Chrome\Application\chrome.exe'),
  (Join-Path ${env:ProgramFiles(x86)} 'Microsoft\Edge\Application\msedge.exe'),
  (Join-Path $env:ProgramFiles 'Microsoft\Edge\Application\msedge.exe')
) | Where-Object { $_ -and (Test-Path -LiteralPath $_) }

$profileDir = Join-Path $dataDir 'chrome-profile'
New-Item -ItemType Directory -Force -Path $profileDir | Out-Null

$browser = $browsers | Select-Object -First 1
if ($browser) {
  Write-Step 'Opening app window...' 'Gray'
  # Fit the window to the real working area: a fixed 1500x960 lands off-screen on
  # a 1366x768 panel. WorkingArea already excludes the taskbar.
  $winW = 1320; $winH = 720; $winX = 30; $winY = 20
  try {
    Add-Type -AssemblyName System.Windows.Forms -ErrorAction Stop
    $wa = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
    $winW = [Math]::Max(1000, [Math]::Min(1500, $wa.Width - 8))
    $winH = [Math]::Max(640, [Math]::Min(960, $wa.Height - 8))
    $winX = [Math]::Max(4, [int](($wa.Width - $winW) / 2))
    $winY = [Math]::Max(4, [int](($wa.Height - $winH) / 2))
  } catch { }
  $browserArgs = @(
    '--app=' + $url,
    ('--user-data-dir=' + $profileDir),
    ('--window-size=' + $winW + ',' + $winH),
    ('--window-position=' + $winX + ',' + $winY),
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-features=Translate,MediaRouter',
    '--disable-sync',
    '--no-service-autorun'
  )
  Start-Process -FilePath $browser -ArgumentList $browserArgs | Out-Null
} else {
  Write-Step '[!] Chrome/Edge not found - opening in the default browser.' 'Yellow'
  Start-Process $url
}

Start-Sleep -Milliseconds 600
Write-Host ''
Write-Step 'Done. Close the DEXS window to finish; run Stop.bat to stop the backend.' 'DarkGray'
Start-Sleep -Milliseconds 900
exit 0
