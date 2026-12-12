# DEXS stop helper - ASCII only (PowerShell 5.1 reads UTF-8 .ps1 without BOM as ANSI).
# Kills the backend recorded in data\runtime.json. Falls back to the DEXS port
# range because an elevated backend refuses Stop-Process from a user shell, and
# a missing/stale runtime.json used to leave the port bound with no way to stop it.

$ErrorActionPreference = 'Continue'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$runtimeFile = Join-Path $root 'data\runtime.json'

$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) {
  try {
    Start-Process -FilePath 'powershell.exe' -Verb RunAs -WindowStyle Hidden -ArgumentList @(
      '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ('"' + $PSCommandPath + '"')
    )
    exit 0
  } catch {
    Write-Host '  [!] Elevation declined - trying as the current user.' -ForegroundColor Yellow
  }
}

$killed = New-Object System.Collections.Generic.List[int]

# Close the native shell first: its FormClosing stops the backend it started, so
# there is no window left pointed at a dead port.
Get-Process -Name 'DEXS' -ErrorAction SilentlyContinue | ForEach-Object {
  try {
    if ($_.MainWindowHandle -ne 0) { [void]$_.CloseMainWindow(); Start-Sleep -Milliseconds 700 }
    if (-not $_.HasExited) { Stop-Process -Id $_.Id -Force -ErrorAction Stop }
    Write-Host ('  DEXS window closed (pid ' + $_.Id + ').') -ForegroundColor DarkGray
  } catch { }
}

if (Test-Path -LiteralPath $runtimeFile) {
  try {
    $j = Get-Content -LiteralPath $runtimeFile -Raw | ConvertFrom-Json
    if ($j.pid) {
      Stop-Process -Id ([int]$j.pid) -Force -ErrorAction Stop
      $killed.Add([int]$j.pid)
    }
  } catch {
    # Stale pid, dead process, or access denied: the port scan below is the real check.
  }
  Remove-Item -LiteralPath $runtimeFile -Force -ErrorAction SilentlyContinue
}

# Port fallback: only node processes bound to the DEXS range, and only when the
# command line names DEXS (readable here because this script is elevated).
foreach ($port in 47821..47830) {
  $conns = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue
  foreach ($c in @($conns)) {
    $proc = Get-Process -Id $c.OwningProcess -ErrorAction SilentlyContinue
    if (-not $proc -or $proc.ProcessName -ne 'node') { continue }
    $cmd = ''
    try { $cmd = (Get-CimInstance Win32_Process -Filter "ProcessId=$($proc.Id)" -ErrorAction Stop).CommandLine } catch { }
    if ($cmd -and $cmd -notlike '*DEXS*') { continue }
    try {
      Stop-Process -Id $proc.Id -Force -ErrorAction Stop
      if (-not $killed.Contains([int]$proc.Id)) { $killed.Add([int]$proc.Id) }
    } catch {
      Write-Host ('  [!] Could not stop pid ' + $proc.Id + ': ' + $_.Exception.Message) -ForegroundColor Yellow
    }
  }
}

if ($killed.Count -gt 0) {
  Write-Host ('  Backend stopped (pid ' + (($killed | Sort-Object -Unique) -join ', ') + ').') -ForegroundColor Green
} else {
  Write-Host '  No DEXS backend was running.' -ForegroundColor DarkGray
}

# Close the dedicated app window too: it is useless without the backend, and it
# carries its own profile, so no other Chrome session is touched.
$profileDir = (Join-Path $root 'data\chrome-profile').ToLower()
Get-CimInstance Win32_Process -Filter "Name='chrome.exe' OR Name='msedge.exe'" -ErrorAction SilentlyContinue |
  Where-Object { $_.CommandLine -and $_.CommandLine.ToLower().Contains($profileDir) } |
  ForEach-Object {
    try { Stop-Process -Id $_.ProcessId -Force -ErrorAction Stop; Write-Host ('  App window closed (pid ' + $_.ProcessId + ').') -ForegroundColor DarkGray } catch { }
  }
