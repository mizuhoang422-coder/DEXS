# DEXS shell build - ASCII only (PowerShell 5.1 reads UTF-8 .ps1 without BOM as ANSI).
# Compiles shell\DEXS.cs into DEXS.exe with the .NET Framework C# compiler.
# Requires the three WebView2 DLLs that ship in shell\.

param(
  [string]$Output = ''
)

$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
if (-not $Output) { $Output = Join-Path $root 'shell\DEXS.exe' }

$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path -LiteralPath $csc)) {
  $csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework\v4.0.30319\csc.exe'
}
if (-not (Test-Path -LiteralPath $csc)) {
  throw 'csc.exe not found. .NET Framework 4.x is required.'
}

$core = Join-Path $root 'shell\Microsoft.Web.WebView2.Core.dll'
$forms = Join-Path $root 'shell\Microsoft.Web.WebView2.WinForms.dll'
$loader = Join-Path $root 'shell\WebView2Loader.dll'
foreach ($f in @($core, $forms, $loader, (Join-Path $root 'shell\DEXS.cs'))) {
  if (-not (Test-Path -LiteralPath $f)) { throw "Missing build input: $f" }
}

$refs = @(
  '/reference:System.dll',
  '/reference:System.Drawing.dll',
  '/reference:System.Windows.Forms.dll',
  ('/reference:' + $core),
  ('/reference:' + $forms)
)

$icon = Join-Path $root 'assets\dexs.ico'
$extra = @()
if (Test-Path -LiteralPath $icon) { $extra += ('/win32icon:' + $icon) }

$cscArgs = @(
  '/nologo',
  '/target:winexe',
  '/platform:anycpu',
  '/optimize+',
  ('/out:' + $Output)
) + $refs + $extra + @((Join-Path $root 'shell\DEXS.cs'))

& $csc @cscArgs
if ($LASTEXITCODE -ne 0) { throw ("csc failed with exit code " + $LASTEXITCODE) }

$size = (Get-Item -LiteralPath $Output).Length
Write-Host ("Built {0} ({1:N0} bytes)" -f $Output, $size) -ForegroundColor Green
Write-Host 'Keep WebView2Loader.dll next to DEXS.exe; the runtime is loaded from the WebView2 Runtime.' -ForegroundColor DarkGray
