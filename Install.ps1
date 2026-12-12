# DEXS installer - creates the desktop + Start Menu shortcuts for the native shell.
# ASCII only. Run once after downloading/extracting the app folder.
#   powershell -ExecutionPolicy Bypass -File Install.ps1
# Optional: -Root "D:\DEXS" to point the shortcuts at another copy.

param(
  [string]$Root = ''
)

$ErrorActionPreference = 'Stop'
if (-not $Root -or $Root.Trim().Length -eq 0) {
  $Root = Split-Path -Parent $MyInvocation.MyCommand.Path
}
$Root = (Resolve-Path -LiteralPath $Root).Path

$exe = Join-Path $Root 'shell\DEXS.exe'
$node = Join-Path $Root 'runtime\node.exe'
if (-not (Test-Path -LiteralPath $exe)) { throw "DEXS.exe not found at $exe" }
if (-not (Test-Path -LiteralPath $node)) { throw "Bundled runtime not found at $node" }

$shell = New-Object -ComObject WScript.Shell

function New-DexsShortcut([string]$path) {
  $dir = Split-Path -Parent $path
  New-Item -ItemType Directory -Force -Path $dir | Out-Null
  $lnk = $shell.CreateShortcut($path)
  $lnk.TargetPath = $exe
  $lnk.WorkingDirectory = $Root
  $lnk.IconLocation = "$exe,0"
  $lnk.Description = 'DEXS - Bo dieu khien hieu nang'
  $lnk.WindowStyle = 1
  $lnk.Save()
  Write-Host ("  shortcut: " + $path) -ForegroundColor DarkGray
}

$desktop = [Environment]::GetFolderPath('Desktop')
$programs = [Environment]::GetFolderPath('Programs')

New-DexsShortcut (Join-Path $desktop 'DEXS.lnk')
New-DexsShortcut (Join-Path $programs 'DEXS.lnk')

# Small marker so the app can tell it was installed (update flow uses this later).
$marker = Join-Path $Root 'data\installed.json'
New-Item -ItemType Directory -Force -Path (Split-Path $marker) | Out-Null
$info = [ordered]@{
  app = 'DEXS'
  version = '1.1.0'
  root = $Root
  exe = $exe
  installedAt = (Get-Date).ToString('s')
}
$info | ConvertTo-Json | Set-Content -LiteralPath $marker -Encoding UTF8

Write-Host ''
Write-Host '  DEXS installed.' -ForegroundColor Green
Write-Host '  Desktop shortcut: DEXS.lnk' -ForegroundColor Gray
Write-Host '  First launch asks for administrator rights once.' -ForegroundColor DarkGray
Write-Host ''
