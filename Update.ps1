# DEXS updater - applies a downloaded package after the app exits.
# ASCII only (PowerShell 5.1 reads BOM-less UTF-8 as ANSI).
#   powershell -ExecutionPolicy Bypass -File Update.ps1 -Zip <path> -Root D:\DEXS -Version 1.1.0

param(
  [Parameter(Mandatory = $true)][string]$Zip,
  [Parameter(Mandatory = $true)][string]$Root,
  [string]$Version = ''
)

$ErrorActionPreference = 'Continue'
$Root = (Resolve-Path -LiteralPath $Root).Path
$dataDir = Join-Path $Root 'data'
$logFile = Join-Path $dataDir 'update.log'
$stamp = (Get-Date).ToString('yyyyMMdd-HHmmss')

function Write-Log([string]$text) {
  try {
    New-Item -ItemType Directory -Force -Path $dataDir | Out-Null
    Add-Content -LiteralPath $logFile -Value ((Get-Date).ToString('s') + '  ' + $text) -Encoding UTF8
  } catch { }
}

Write-Log ('update start zip=' + $Zip + ' version=' + $Version)
if (-not (Test-Path -LiteralPath $Zip)) { Write-Log 'zip missing'; exit 2 }

# Wait for the shell to close so no file is locked.
$shell = Get-Process -Name 'DEXS' -ErrorAction SilentlyContinue
if ($shell) {
  try { $shell | Wait-Process -Timeout 30 -ErrorAction SilentlyContinue } catch { }
  Get-Process -Name 'DEXS' -ErrorAction SilentlyContinue | ForEach-Object {
    try { Stop-Process -Id $_.Id -Force -ErrorAction Stop } catch { }
  }
}

# Stop the backend recorded in runtime.json (it may outlive a crashed shell).
$runtimeFile = Join-Path $dataDir 'runtime.json'
if (Test-Path -LiteralPath $runtimeFile) {
  try {
    $j = Get-Content -LiteralPath $runtimeFile -Raw | ConvertFrom-Json
    if ($j.pid) { Stop-Process -Id $j.pid -Force -ErrorAction SilentlyContinue }
  } catch { }
}
Start-Sleep -Milliseconds 700

# Backup the code files that the package can replace. data\ and runtime\ stay untouched.
$backupDir = Join-Path $dataDir ('backup-' + $stamp)
New-Item -ItemType Directory -Force -Path $backupDir | Out-Null
foreach ($item in @('server.js', 'features.js', 'tweaks.js', 'update.json', 'Install.ps1', 'Update.ps1', 'Stop.ps1', 'Elevate.ps1', 'Start.bat', 'Stop.bat')) {
  $src = Join-Path $Root $item
  if (Test-Path -LiteralPath $src) { Copy-Item -LiteralPath $src -Destination $backupDir -Force }
}
foreach ($dir in @('public', 'shell', 'assets', 'tools')) {
  $src = Join-Path $Root $dir
  if (Test-Path -LiteralPath $src) { Copy-Item -LiteralPath $src -Destination $backupDir -Recurse -Force }
}
Write-Log ('backup -> ' + $backupDir)

$tmp = Join-Path $env:TEMP ('dexs-update-' + $stamp)
New-Item -ItemType Directory -Force -Path $tmp | Out-Null
try {
  Expand-Archive -LiteralPath $Zip -DestinationPath $tmp -Force
} catch {
  Write-Log ('extract failed: ' + $_.Exception.Message)
  exit 3
}

# Accept either the package root or a single DEXS folder inside it.
$srcRoot = $tmp
if (-not (Test-Path -LiteralPath (Join-Path $srcRoot 'server.js'))) {
  $candidates = @(Get-ChildItem -LiteralPath $tmp -Directory | Where-Object { Test-Path -LiteralPath (Join-Path $_.FullName 'server.js') })
  if ($candidates.Count -gt 0) { $srcRoot = $candidates[0].FullName }
}
if (-not (Test-Path -LiteralPath (Join-Path $srcRoot 'server.js'))) {
  Write-Log 'package does not contain server.js'
  exit 4
}
Write-Log ('package root = ' + $srcRoot)

# Copy every top-level item except data\ and runtime\.
$items = @(Get-ChildItem -LiteralPath $srcRoot -Force)
foreach ($item in $items) {
  if ($item.Name -in @('data', 'runtime')) { continue }
  $dest = Join-Path $Root $item.Name
  try {
    if ($item.PSIsContainer) {
      if (Test-Path -LiteralPath $dest) { Remove-Item -LiteralPath $dest -Recurse -Force -ErrorAction SilentlyContinue }
      Copy-Item -LiteralPath $item.FullName -Destination $dest -Recurse -Force -ErrorAction Stop
    } else {
      Copy-Item -LiteralPath $item.FullName -Destination $dest -Force -ErrorAction Stop
    }
  } catch {
    Write-Log ('copy ' + $item.Name + ' failed: ' + $_.Exception.Message)
  }
}

$marker = Join-Path $dataDir 'installed.json'
$info = [ordered]@{
  app = 'DEXS'
  version = $(if ($Version) { $Version } else { 'unknown' })
  root = $Root
  exe = (Join-Path $Root 'shell\DEXS.exe')
  installedAt = (Get-Date).ToString('s')
}
try { $info | ConvertTo-Json | Set-Content -LiteralPath $marker -Encoding UTF8 } catch { }
Write-Log ('installed marker updated to ' + $info.version)

Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue

$exe = Join-Path $Root 'shell\DEXS.exe'
if (Test-Path -LiteralPath $exe) {
  try { Start-Process -FilePath $exe -WorkingDirectory $Root } catch { Write-Log ('relaunch failed: ' + $_.Exception.Message) }
}
Write-Log 'update done'
