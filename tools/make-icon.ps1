# DEXS icon builder - draws the crown/oxblood mark and writes a multi-size .ico
# ASCII only: PowerShell 5.1 reads BOM-less UTF-8 as ANSI.

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$outIco = 'D:\DEXS\assets\dexs.ico'
$outPng = 'D:\DEXS\assets\dexs.png'
New-Item -ItemType Directory -Force -Path (Split-Path $outIco) | Out-Null

function New-RoundRect([float]$x, [float]$y, [float]$w, [float]$h, [float]$r) {
  $p = New-Object System.Drawing.Drawing2D.GraphicsPath
  $d = $r * 2
  $p.AddArc($x, $y, $d, $d, 180, 90)
  $p.AddArc($x + $w - $d, $y, $d, $d, 270, 90)
  $p.AddArc($x + $w - $d, $y + $h - $d, $d, $d, 0, 90)
  $p.AddArc($x, $y + $h - $d, $d, $d, 90, 90)
  $p.CloseFigure()
  return $p
}

$master = New-Object System.Drawing.Bitmap 256, 256, ([System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
$g = [System.Drawing.Graphics]::FromImage($master)
$g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
$g.Clear([System.Drawing.Color]::FromArgb(255, 14, 13, 12))

# oxblood aura behind the crown
for ($i = 40; $i -ge 0; $i--) {
  $t = $i / 40.0
  $rw = 120 + 150 * $t
  $rh = 90 + 110 * $t
  $a = [int](46 * (1 - $t) * (1 - $t))
  $brush = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb($a, 132, 16, 34))
  $g.FillEllipse($brush, 128 - $rw / 2, 132 - $rh / 2, $rw, $rh)
  $brush.Dispose()
}

# frame
$frame = New-RoundRect 7 7 242 242 54
$framePen = New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb(200, 198, 162, 92)), 3
$g.DrawPath($framePen, $frame)
$framePen.Dispose()
$frame.Dispose()

# crown body
$pts = @(
  (New-Object System.Drawing.PointF 42, 177),
  (New-Object System.Drawing.PointF 55, 77),
  (New-Object System.Drawing.PointF 92, 126),
  (New-Object System.Drawing.PointF 128, 54),
  (New-Object System.Drawing.PointF 164, 126),
  (New-Object System.Drawing.PointF 201, 77),
  (New-Object System.Drawing.PointF 214, 177)
)
$bodyRect = New-Object System.Drawing.RectangleF 34, 48, 188, 136
$bodyBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush $bodyRect, ([System.Drawing.Color]::FromArgb(255, 245, 218, 150)), ([System.Drawing.Color]::FromArgb(255, 118, 88, 38)), ([System.Drawing.Drawing2D.LinearGradientMode]::Vertical)
$bodyPen = New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb(240, 250, 226, 170)), 3
$g.FillPolygon($bodyBrush, $pts)
$g.DrawPolygon($bodyPen, $pts)
$bodyBrush.Dispose(); $bodyPen.Dispose()

# base band
$bandRect = New-Object System.Drawing.RectangleF 39, 168, 178, 36
$bandBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush $bandRect, ([System.Drawing.Color]::FromArgb(255, 224, 188, 112)), ([System.Drawing.Color]::FromArgb(255, 128, 94, 40)), ([System.Drawing.Drawing2D.LinearGradientMode]::Vertical)
$bandPen = New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb(235, 250, 228, 176)), 2.5
$g.FillRectangle($bandBrush, $bandRect)
$g.DrawRectangle($bandPen, 39, 168, 178, 36)
$bandBrush.Dispose(); $bandPen.Dispose()

# gems
$gems = @(
  @(128, 188, 15),
  @(82, 188, 11),
  @(174, 188, 11)
)
foreach ($gem in $gems) {
  $gx = $gem[0]; $gy = $gem[1]; $gr = $gem[2]
  $gr2 = New-Object System.Drawing.RectangleF ($gx - $gr), ($gy - $gr), ($gr * 2), ($gr * 2)
  $gb = New-Object System.Drawing.Drawing2D.LinearGradientBrush $gr2, ([System.Drawing.Color]::FromArgb(255, 196, 48, 66)), ([System.Drawing.Color]::FromArgb(255, 58, 6, 14)), ([System.Drawing.Drawing2D.LinearGradientMode]::ForwardDiagonal)
  $gp = New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb(255, 240, 208, 140)), 2
  $g.FillEllipse($gb, $gr2)
  $g.DrawEllipse($gp, $gr2)
  $gb.Dispose(); $gp.Dispose()
  $hi = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(150, 255, 226, 214))
  $g.FillEllipse($hi, $gx - $gr * 0.55, $gy - $gr * 0.65, $gr * 0.85, $gr * 0.62)
  $hi.Dispose()
}

# spike tips
foreach ($tip in @(@(55,77), @(128,54), @(201,77))) {
  $tb = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(255, 248, 222, 160))
  $g.FillEllipse($tb, $tip[0] - 6, $tip[1] - 6, 12, 12)
  $tb.Dispose()
}

$g.Dispose()
$master.Save($outPng, [System.Drawing.Imaging.ImageFormat]::Png)

Add-Type -Namespace DEXS -Name IconNative -MemberDefinition '[DllImport("user32.dll")] public static extern bool DestroyIcon(IntPtr hIcon);'

# ---- multi-size ico -------------------------------------------------------
$sizes = @(16, 24, 32, 48, 64, 128, 256)
$images = @()
$metas = @()

foreach ($size in $sizes) {
  $scaled = New-Object System.Drawing.Bitmap $size, $size, ([System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $sg = [System.Drawing.Graphics]::FromImage($scaled)
  $sg.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $sg.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $sg.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
  $sg.DrawImage($master, 0, 0, $size, $size)
  $sg.Dispose()

  $hicon = $scaled.GetHicon()
  $icon = [System.Drawing.Icon]::FromHandle($hicon)
  $ms = New-Object System.IO.MemoryStream
  $icon.Save($ms)
  $bytes = $ms.ToArray()
  $len = [BitConverter]::ToInt32($bytes, 14)
  $off = [BitConverter]::ToInt32($bytes, 18)
  $img = New-Object byte[] $len
  [Array]::Copy($bytes, $off, $img, 0, $len)
  $images += , $img
  $metas += , @($size, $len)
  $ms.Dispose()
  $icon.Dispose()
  [Void][DEXS.IconNative]::DestroyIcon($hicon)
  $scaled.Dispose()
}

$out = New-Object System.IO.MemoryStream
$bw = New-Object System.IO.BinaryWriter $out
$bw.Write([UInt16]0)
$bw.Write([UInt16]1)
$bw.Write([UInt16]$sizes.Count)
$offset = 6 + 16 * $sizes.Count
for ($i = 0; $i -lt $sizes.Count; $i++) {
  $size = $metas[$i][0]
  $len = $metas[$i][1]
  $bw.Write([Byte]$(if ($size -ge 256) { 0 } else { $size }))
  $bw.Write([Byte]$(if ($size -ge 256) { 0 } else { $size }))
  $bw.Write([Byte]0)
  $bw.Write([Byte]0)
  $bw.Write([UInt16]1)
  $bw.Write([UInt16]32)
  $bw.Write([UInt32]$len)
  $bw.Write([UInt32]$offset)
  $offset += $len
}
foreach ($img in $images) { $bw.Write($img) }
$bw.Flush()
[System.IO.File]::WriteAllBytes($outIco, $out.ToArray())
$bw.Dispose(); $out.Dispose(); $master.Dispose()

"ico bytes: " + (Get-Item $outIco).Length
"png bytes: " + (Get-Item $outPng).Length
