# DEXS elevation helper — ASCII only (PowerShell 5.1 reads UTF-8 .ps1 without BOM as ANSI).
# Runs elevated after the UAC prompt: replaces the read-only backend with an
# administrator backend on the same port and the same session token, so the
# already-open DEXS window keeps working without a reload.

param(
  [int]$Port = 47821,
  [string]$Token = '',
  [string]$NodePath = ''
)

$ErrorActionPreference = 'Continue'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location -LiteralPath $root

$dataDir = Join-Path $root 'data'
$runtimeFile = Join-Path $dataDir 'runtime.json'
$outLog = Join-Path $dataDir 'server.log'
$errLog = Join-Path $dataDir 'server.err.log'

Start-Sleep -Milliseconds 350

# Prefer the node.exe bundled with the app: an installed copy must elevate on a
# machine with no global Node. A missing/invalid path falls back to PATH so the
# old behaviour still works on this dev box.
$nodeExe = $null
if ($NodePath -and (Test-Path -LiteralPath $NodePath)) { $nodeExe = $NodePath }
if (-not $nodeExe) {
  $nodeCmd = Get-Command node -ErrorAction SilentlyContinue
  if ($nodeCmd) { $nodeExe = $nodeCmd.Source }
}
if (-not $nodeExe) { exit 2 }

if (Test-Path $runtimeFile) {
  try {
    $j = Get-Content $runtimeFile -Raw | ConvertFrom-Json
    if ($j.pid) { Stop-Process -Id $j.pid -Force -ErrorAction SilentlyContinue }
  } catch { }
}

# Wait for the old listener to release the port.
for ($i = 0; $i -lt 20; $i++) {
  $busy = $false
  try {
    $c = New-Object System.Net.Sockets.TcpClient
    $c.Connect('127.0.0.1', $Port)
    $busy = $true
    $c.Close()
  } catch { $busy = $false }
  if (-not $busy) { break }
  Start-Sleep -Milliseconds 200
}

$env:DEXS_TOKEN = $Token
$env:DEXS_PORT = "$Port"

Start-Process -FilePath $nodeExe `
  -ArgumentList @('"' + (Join-Path $root 'server.js') + '"') `
  -WorkingDirectory $root -WindowStyle Hidden `
  -RedirectStandardOutput $outLog -RedirectStandardError $errLog | Out-Null

# Wait until the new backend answers and confirms it is elevated.
for ($i = 0; $i -lt 80; $i++) {
  Start-Sleep -Milliseconds 300
  try {
    $h = Invoke-RestMethod -Uri ("http://127.0.0.1:$Port/api/health") -TimeoutSec 2
    if ($h.ok -and $h.admin) { break }
  } catch { }
}

exit 0
