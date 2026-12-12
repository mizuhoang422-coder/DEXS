// DEXS native shell - WinForms + WebView2
// file: DEXS.cs | target: Windows 10/11 x64 | compiler: csc.exe (.NET Framework 4.x)
// Builds DEXS.exe: single instance, self-elevation, backend lifecycle, dark chrome.

using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Net;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
using WinTimer = System.Windows.Forms.Timer;

[assembly: System.Reflection.AssemblyTitle("DEXS Performance Suite")]
[assembly: System.Reflection.AssemblyProduct("DEXS")]
[assembly: System.Reflection.AssemblyCompany("DEXS")]
[assembly: System.Reflection.AssemblyDescription("DEXS - Windows optimization suite")]
[assembly: System.Reflection.AssemblyVersion("1.0.0.0")]
[assembly: System.Reflection.AssemblyFileVersion("1.0.0.0")]

static class Native
{
    [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool DestroyIcon(IntPtr hIcon);
    [DllImport("dwmapi.dll")] public static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int value, int size);
    [DllImport("shell32.dll", CharSet = CharSet.Unicode)] public static extern int SetCurrentProcessExplicitAppUserModelID(string appId);

    public const int SW_RESTORE = 9;
}

static class Logger
{
    private static readonly object Gate = new object();
    private static string _file;

    public static void Init(string root)
    {
        try { _file = Path.Combine(root, "data", "shell.log"); } catch { }
    }

    public static void Write(string text)
    {
        if (_file == null) return;
        try
        {
            lock (Gate)
            {
                Directory.CreateDirectory(Path.GetDirectoryName(_file));
                File.AppendAllText(_file, DateTime.Now.ToString("s") + "  " + text + Environment.NewLine);
            }
        }
        catch { }
    }
}

static class Palette
{
    public static readonly Color Charcoal = Color.FromArgb(16, 15, 14);
    public static readonly Color CharcoalDeep = Color.FromArgb(10, 9, 8);
    public static readonly Color Gold = Color.FromArgb(214, 178, 106);
    public static readonly Color GoldBright = Color.FromArgb(240, 214, 150);
    public static readonly Color GoldDark = Color.FromArgb(122, 92, 42);
    public static readonly Color Oxblood = Color.FromArgb(112, 18, 32);
    public static readonly Color Ivory = Color.FromArgb(238, 231, 216);
    public static readonly Color Muted = Color.FromArgb(158, 148, 132);
}

static class CrownArt
{
    // Normalized crown geometry, drawn inside the given box.
    public static void Draw(Graphics g, RectangleF box)
    {
        g.SmoothingMode = SmoothingMode.AntiAlias;
        float x = box.X, y = box.Y, w = box.Width, h = box.Height;
        Func<float, float, PointF> P = (nx, ny) => new PointF(x + nx * w, y + ny * h);

        // Aura: layered oxblood ellipses behind the crown.
        for (int i = 0; i < 22; i++)
        {
            float t = i / 21f;
            float rw = w * (0.55f + 0.55f * t);
            float rh = h * (0.40f + 0.45f * t);
            int alpha = (int)(26 * (1f - t) * (1f - t));
            using (var b = new SolidBrush(Color.FromArgb(alpha, 128, 16, 34)))
                g.FillEllipse(b, x + (w - rw) / 2f, y + h * 0.52f - rh / 2f, rw, rh);
        }

        PointF[] body = new[] {
            P(0.165f, 0.690f), P(0.215f, 0.300f), P(0.360f, 0.492f),
            P(0.500f, 0.212f), P(0.640f, 0.492f), P(0.785f, 0.300f), P(0.835f, 0.690f)
        };

        using (var grad = new LinearGradientBrush(
            new RectangleF(x, y + h * 0.2f, w, h * 0.55f),
            Palette.GoldBright, Palette.GoldDark, LinearGradientMode.Vertical))
        using (var pen = new Pen(Color.FromArgb(230, 246, 222, 164), Math.Max(1f, w * 0.008f)))
        {
            g.FillPolygon(grad, body);
            g.DrawPolygon(pen, body);
        }

        // Base band.
        var band = new RectangleF(x + w * 0.155f, y + h * 0.660f, w * 0.690f, h * 0.135f);
        using (var grad = new LinearGradientBrush(band, Palette.Gold, Palette.GoldDark, LinearGradientMode.Vertical))
        using (var pen = new Pen(Color.FromArgb(220, 250, 228, 176), Math.Max(1f, w * 0.007f)))
        {
            g.FillRectangle(grad, band);
            g.DrawRectangle(pen, band.X, band.Y, band.Width, band.Height);
        }

        // Gems: oxblood cabochons with a highlight.
        float gem = w * 0.058f;
        PointF[] gems = { P(0.500f, 0.735f), P(0.320f, 0.735f), P(0.680f, 0.735f) };
        for (int i = 0; i < gems.Length; i++)
        {
            float r = i == 0 ? gem * 1.12f : gem * 0.86f;
            var rc = new RectangleF(gems[i].X - r, gems[i].Y - r, r * 2, r * 2);
            using (var rim = new Pen(Palette.GoldBright, Math.Max(1f, w * 0.006f)))
            using (var b = new LinearGradientBrush(rc, Color.FromArgb(190, 46, 62), Color.FromArgb(60, 6, 14), LinearGradientMode.ForwardDiagonal))
            {
                g.FillEllipse(b, rc);
                g.DrawEllipse(rim, rc);
            }
            using (var hi = new SolidBrush(Color.FromArgb(150, 255, 226, 214)))
                g.FillEllipse(hi, rc.X + rc.Width * 0.22f, rc.Y + rc.Height * 0.16f, rc.Width * 0.26f, rc.Height * 0.20f);
        }

        // Spike tips.
        foreach (var tip in new[] { P(0.215f, 0.300f), P(0.500f, 0.212f), P(0.785f, 0.300f) })
        {
            float r = w * 0.026f;
            using (var b = new SolidBrush(Palette.GoldBright))
                g.FillEllipse(b, tip.X - r, tip.Y - r, r * 2, r * 2);
        }
    }

    public static void Wordmark(Graphics g, RectangleF box, string text, float size, Color color)
    {
        g.SmoothingMode = SmoothingMode.AntiAlias;
        g.TextRenderingHint = System.Drawing.Text.TextRenderingHint.AntiAliasGridFit;
        using (var f = new Font("Georgia", size, FontStyle.Bold, GraphicsUnit.Pixel))
        using (var b = new SolidBrush(color))
        {
            float gap = size * 0.18f;
            SizeF[] widths = new SizeF[text.Length];
            float total = 0;
            for (int i = 0; i < text.Length; i++)
            {
                widths[i] = g.MeasureString(text[i].ToString(), f, PointF.Empty, StringFormat.GenericTypographic);
                total += widths[i].Width + (i < text.Length - 1 ? gap : 0);
            }
            float cx = box.X + (box.Width - total) / 2f;
            float cy = box.Y + (box.Height - f.GetHeight(g)) / 2f;
            for (int i = 0; i < text.Length; i++)
            {
                g.DrawString(text[i].ToString(), f, b, cx, cy, StringFormat.GenericTypographic);
                cx += widths[i].Width + gap;
            }
        }
    }
}

class SplashForm : Form
{
    private readonly WinTimer _spin = new WinTimer();
    private readonly WinTimer _fade = new WinTimer();
    private float _angle;
    private string _status = "\u0110ang kh\u1edfi \u0111\u1ed9ng l\u00f5i DEXS...";

    public SplashForm()
    {
        FormBorderStyle = FormBorderStyle.None;
        StartPosition = FormStartPosition.CenterScreen;
        ClientSize = new Size(460, 300);
        BackColor = Palette.CharcoalDeep;
        ShowInTaskbar = false;
        TopMost = true;
        Opacity = 0;
        DoubleBuffered = true;

        _spin.Interval = 33;
        _spin.Tick += (s, e) => { _angle = (_angle + 4.5f) % 360f; Invalidate(); };
        _spin.Start();

        _fade.Interval = 24;
        _fade.Tick += (s, e) =>
        {
            Opacity = Math.Min(1, Opacity + 0.12);
            if (Opacity >= 1) _fade.Stop();
        };
        _fade.Start();
    }

    public void SetStatus(string text)
    {
        if (IsDisposed) return;
        _status = text;
        Invalidate();
    }

    protected override void OnPaint(PaintEventArgs e)
    {
        var g = e.Graphics;
        g.SmoothingMode = SmoothingMode.AntiAlias;
        using (var bg = new LinearGradientBrush(ClientRectangle, Palette.Charcoal, Palette.CharcoalDeep, 90f))
            g.FillRectangle(bg, ClientRectangle);

        // thin gold frame
        using (var pen = new Pen(Color.FromArgb(90, Palette.Gold), 1f))
            g.DrawRectangle(pen, 0.5f, 0.5f, ClientSize.Width - 1.5f, ClientSize.Height - 1.5f);

        // rotating arc
        var ring = new RectangleF(ClientSize.Width / 2f - 66, 46, 132, 132);
        using (var track = new Pen(Color.FromArgb(34, Palette.Gold), 2f))
            g.DrawEllipse(track, ring);
        using (var arc = new Pen(Palette.Gold, 2.4f))
        {
            arc.StartCap = LineCap.Round;
            arc.EndCap = LineCap.Round;
            g.DrawArc(arc, ring, _angle, 104f);
        }

        CrownArt.Draw(g, new RectangleF(ClientSize.Width / 2f - 40, 74, 80, 76));
        CrownArt.Wordmark(g, new RectangleF(0, 172, ClientSize.Width, 46), "DEXS", 34, Palette.Ivory);

        using (var f = new Font("Segoe UI", 9.5f, FontStyle.Regular, GraphicsUnit.Point))
        using (var b = new SolidBrush(Palette.Muted))
        using (var sf = new StringFormat { Alignment = StringAlignment.Center })
            g.DrawString(_status, f, b, new RectangleF(24, 228, ClientSize.Width - 48, 22), sf);

        using (var f = new Font("Segoe UI", 8f, FontStyle.Regular, GraphicsUnit.Point))
        using (var b = new SolidBrush(Color.FromArgb(110, Palette.Muted)))
        using (var sf = new StringFormat { Alignment = StringAlignment.Center })
            g.DrawString("v1.0.0  \u00b7  Performance Suite", f, b, new RectangleF(24, 258, ClientSize.Width - 48, 18), sf);
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing) { _spin.Dispose(); _fade.Dispose(); }
        base.Dispose(disposing);
    }
}

class BootOverlay : Control
{
    private readonly WinTimer _spin = new WinTimer();
    private float _angle;
    private string _status = "\u0110ang t\u1ea3i giao di\u1ec7n...";
    private string _error;
    private Button _retry;

    public BootOverlay()
    {
        Dock = DockStyle.Fill;
        BackColor = Palette.CharcoalDeep;
        DoubleBuffered = true;
        _spin.Interval = 33;
        _spin.Tick += (s, e) => { _angle = (_angle + 5f) % 360f; Invalidate(); };
        _spin.Start();
    }

    public void SetStatus(string text) { _status = text; Invalidate(); }

    public void Fail(string message)
    {
        _spin.Stop();
        _error = message;
        if (_retry == null)
        {
            _retry = new Button
            {
                Text = "Th\u1eed l\u1ea1i",
                FlatStyle = FlatStyle.Flat,
                ForeColor = Palette.Ivory,
                BackColor = Color.FromArgb(38, 30, 20),
                Size = new Size(120, 34)
            };
            _retry.FlatAppearance.BorderColor = Palette.GoldDark;
            _retry.Click += (s, e) => Application.Restart();
            Controls.Add(_retry);
            CenterRetry();
        }
        _retry.Visible = true;
        Invalidate();
    }

    private void CenterRetry()
    {
        if (_retry == null) return;
        _retry.Location = new Point((Width - _retry.Width) / 2, Height / 2 + 76);
    }

    protected override void OnResize(EventArgs e) { base.OnResize(e); CenterRetry(); }

    protected override void OnPaint(PaintEventArgs e)
    {
        var g = e.Graphics;
        g.SmoothingMode = SmoothingMode.AntiAlias;
        using (var bg = new LinearGradientBrush(ClientRectangle, Palette.Charcoal, Palette.CharcoalDeep, 90f))
            g.FillRectangle(bg, ClientRectangle);

        int cx = Width / 2, cy = Height / 2 - 50;
        var ring = new RectangleF(cx - 74, cy - 74, 148, 148);
        using (var track = new Pen(Color.FromArgb(30, Palette.Gold), 2f))
            g.DrawEllipse(track, ring);
        using (var arc = new Pen(Palette.Gold, 2.6f))
        {
            arc.StartCap = LineCap.Round; arc.EndCap = LineCap.Round;
            g.DrawArc(arc, ring, _angle, 110f);
        }
        CrownArt.Draw(g, new RectangleF(cx - 44, cy - 42, 88, 84));
        CrownArt.Wordmark(g, new RectangleF(0, cy + 60, Width, 44), "DEXS", 30, Palette.Ivory);

        string line = _error == null ? _status : "Kh\u00f4ng t\u1ea3i \u0111\u01b0\u1ee3c giao di\u1ec7n.";
        using (var f = new Font("Segoe UI", 9.5f))
        using (var b = new SolidBrush(_error == null ? Palette.Muted : Color.FromArgb(214, 128, 118)))
        using (var sf = new StringFormat { Alignment = StringAlignment.Center })
            g.DrawString(line, f, b, new RectangleF(20, cy + 108, Width - 40, 22), sf);

        if (_error != null)
        {
            using (var f2 = new Font("Segoe UI", 8f))
            using (var b2 = new SolidBrush(Color.FromArgb(150, Palette.Muted)))
            using (var sf2 = new StringFormat { Alignment = StringAlignment.Center })
                g.DrawString(_error.Length > 220 ? _error.Substring(0, 220) + "\u2026" : _error, f2, b2,
                    new RectangleF(40, cy + 130, Width - 80, 40), sf2);
        }
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing) _spin.Dispose();
        base.Dispose(disposing);
    }
}

class BackendLauncher
{
    private readonly string _root;
    private Process _proc;
    private bool _stopped;
    public bool Started { get; private set; }
    public int Port { get; private set; }

    public BackendLauncher(string root) { _root = root; }

    public int StartOrFind(Action<string> status, out string error)
    {
        error = null;
        if (_stopped) return 0;
        status("Đang kiểm tra lõi DEXS...");

        // A refused loopback connect can take 1-2s on this stack, so probing all
        // ten ports before boot cost ~7s. runtime.json names the exact port the
        // last backend bound; verify its pid is alive first, then one probe.
        int known = KnownLivePort();
        if (known > 0)
        {
            Port = known;
            Started = false;
            status("Đã kết nối lõi đang chạy.");
            return known;
        }

        string node = FindNode();
        if (node == null)
        {
            error = "Không tìm thấy node.exe. Đặt node.exe vào thư mục runtime\\ của DEXS hoặc cài Node.js 18+.";
            return 0;
        }

        status("Đang khởi động lõi DEXS...");
        int oldPid = ReadRuntime().Pid;
        var data = Path.Combine(_root, "data");
        Directory.CreateDirectory(data);
        var psi = new ProcessStartInfo(node, "\"" + Path.Combine(_root, "server.js") + "\"")
        {
            WorkingDirectory = _root,
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true
        };

        try
        {
            _proc = new Process { StartInfo = psi, EnableRaisingEvents = true };
            var logLock = new object();
            string outLog = Path.Combine(data, "server.log");
            string errLog = Path.Combine(data, "server.err.log");
            Action<string, string> append = (path, line) =>
            {
                try { lock (logLock) File.AppendAllText(path, line + Environment.NewLine, Encoding.UTF8); }
                catch { }
            };
            _proc.OutputDataReceived += (s, e) => { if (e.Data != null) append(outLog, e.Data); };
            _proc.ErrorDataReceived += (s, e) => { if (e.Data != null) append(errLog, e.Data); };
            _proc.Start();
            _proc.BeginOutputReadLine();
            _proc.BeginErrorReadLine();
            Started = true;
            if (_stopped) { try { _proc.Kill(); } catch { } return 0; }
        }
        catch (Exception ex)
        {
            error = "Không chạy được node.exe: " + ex.Message;
            return 0;
        }

        for (int i = 0; i < 400; i++)
        {
            Thread.Sleep(120);
            if (_proc.HasExited) break;
            var rt = ReadRuntime();
            if (rt.Port > 0 && rt.Pid > 0 && rt.Pid != oldPid && IsDexs(rt.Port))
            {
                Port = rt.Port;
                status("Lõi DEXS đã sẵn sàng.");
                return rt.Port;
            }
            if (i % 20 == 0) status("Đang chờ backend trả lời...");
        }

        error = "Backend không trả lời trên cổng 47821-47830.";
        try
        {
            var errLog = Path.Combine(data, "server.err.log");
            if (File.Exists(errLog))
            {
                var tail = File.ReadAllText(errLog);
                if (tail.Length > 400) tail = tail.Substring(tail.Length - 400);
                if (tail.Trim().Length > 0) error += " " + tail.Trim();
            }
        }
        catch { }
        return 0;
    }

    private static bool IsDexs(int port)
    {
        try
        {
            var req = (HttpWebRequest)WebRequest.Create("http://127.0.0.1:" + port + "/api/health");
            req.Timeout = 700;
            req.ReadWriteTimeout = 700;
            req.Proxy = null;
            using (var resp = (HttpWebResponse)req.GetResponse())
            using (var sr = new StreamReader(resp.GetResponseStream()))
            {
                var body = sr.ReadToEnd();
                return resp.StatusCode == HttpStatusCode.OK && body.IndexOf("\"ok\":true", StringComparison.Ordinal) >= 0;
            }
        }
        catch { return false; }
    }

    private struct RuntimeInfo { public int Port; public int Pid; }

    private RuntimeInfo ReadRuntime()
    {
        var info = new RuntimeInfo();
        try
        {
            var file = Path.Combine(_root, "data", "runtime.json");
            if (!File.Exists(file)) return info;
            var text = File.ReadAllText(file);
            var mp = System.Text.RegularExpressions.Regex.Match(text, "\"port\"\\s*:\\s*(\\d+)");
            var md = System.Text.RegularExpressions.Regex.Match(text, "\"pid\"\\s*:\\s*(\\d+)");
            if (mp.Success) info.Port = int.Parse(mp.Groups[1].Value);
            if (md.Success) info.Pid = int.Parse(md.Groups[1].Value);
        }
        catch { }
        return info;
    }

    private int KnownLivePort()
    {
        var rt = ReadRuntime();
        if (rt.Port <= 0 || rt.Pid <= 0) return 0;
        try
        {
            using (var p = Process.GetProcessById(rt.Pid))
            {
                if (p.HasExited || !p.ProcessName.Equals("node", StringComparison.OrdinalIgnoreCase)) return 0;
            }
        }
        catch { return 0; }
        return IsDexs(rt.Port) ? rt.Port : 0;
    }

    private string FindNode()
    {
        var bundled = Path.Combine(_root, "runtime", "node.exe");
        if (File.Exists(bundled)) return bundled;

        var env = Environment.GetEnvironmentVariable("DEXS_NODE");
        if (!string.IsNullOrEmpty(env) && File.Exists(env)) return env;

        foreach (var dir in (Environment.GetEnvironmentVariable("PATH") ?? "").Split(';'))
        {
            try
            {
                if (dir.Trim().Length == 0) continue;
                var candidate = Path.Combine(dir.Trim(), "node.exe");
                if (File.Exists(candidate)) return candidate;
            }
            catch { }
        }

        var pf = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "nodejs", "node.exe");
        return File.Exists(pf) ? pf : null;
    }

    public void Stop()
    {
        _stopped = true;
        if (!Started) return;
        try
        {
            int pid = 0;
            if (_proc != null)
            {
                try { if (!_proc.HasExited) pid = _proc.Id; } catch { }
            }
            if (pid == 0)
            {
                var runtime = Path.Combine(_root, "data", "runtime.json");
                if (File.Exists(runtime))
                {
                    var m = System.Text.RegularExpressions.Regex.Match(File.ReadAllText(runtime), "\"pid\"\\s*:\\s*(\\d+)");
                    if (m.Success) pid = int.Parse(m.Groups[1].Value);
                }
            }
            if (pid > 0)
            {
                var psi = new ProcessStartInfo("taskkill", "/PID " + pid + " /T /F")
                {
                    UseShellExecute = false,
                    CreateNoWindow = true
                };
                Process.Start(psi);
            }
        }
        catch { }
    }
}

class MainForm : Form
{
    private readonly BackendLauncher _backend;
    private readonly WebView2 _web;
    private readonly BootOverlay _overlay;
    private readonly string _root;
    private bool _closing;

    public MainForm(BackendLauncher backend, string root)
    {
        _backend = backend;
        _root = root;

        Text = "DEXS - Performance Suite";
        BackColor = Palette.CharcoalDeep;
        AutoScaleMode = AutoScaleMode.Dpi;
        DoubleBuffered = true;
        try { Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch { }

        var wa = Screen.PrimaryScreen.WorkingArea;
        int w = Math.Max(1024, Math.Min(1440, wa.Width - 16));
        int h = Math.Max(660, Math.Min(900, wa.Height - 16));
        StartPosition = FormStartPosition.Manual;
        Size = new Size(w, h);
        Location = new Point(wa.X + (wa.Width - w) / 2, wa.Y + (wa.Height - h) / 2);
        MinimumSize = new Size(1024, 660);

        _web = new WebView2 { Dock = DockStyle.Fill, DefaultBackgroundColor = Palette.Charcoal };
        _overlay = new BootOverlay { Dock = DockStyle.Fill };
        Controls.Add(_web);
        Controls.Add(_overlay);
        _overlay.BringToFront();

        Load += OnLoaded;
        FormClosing += OnClosing;
    }

    protected override void OnHandleCreated(EventArgs e)
    {
        base.OnHandleCreated(e);
        ApplyDarkChrome();
    }

    private void ApplyDarkChrome()
    {
        try
        {
            int on = 1;
            if (Native.DwmSetWindowAttribute(Handle, 20, ref on, 4) != 0)
                Native.DwmSetWindowAttribute(Handle, 19, ref on, 4);

            // Win11 caption colors: COLORREF is 0x00BBGGRR.
            int caption = 0x000E0F10; // #100F0E charcoal
            int text = 0x00D8E7EE;    // #EEE7D8 ivory
            int border = 0x005A4A34;  // muted gold edge
            Native.DwmSetWindowAttribute(Handle, 35, ref caption, 4);
            Native.DwmSetWindowAttribute(Handle, 36, ref text, 4);
            Native.DwmSetWindowAttribute(Handle, 34, ref border, 4);
        }
        catch { }
    }

    private async void OnLoaded(object sender, EventArgs e)
    {
        var clock = Stopwatch.StartNew();
        Logger.Write("window shown");
        string error = null;
        int port = 0;

        try
        {
            var backendTask = Task.Run(() =>
            {
                port = _backend.StartOrFind(msg =>
                {
                    try { BeginInvoke(new Action(() => _overlay.SetStatus(msg))); } catch { }
                }, out error);
                Logger.Write("backend task done port=" + port + (error == null ? "" : " err=" + error));
            });

            var userData = Path.Combine(_root, "data", "webview2");
            Directory.CreateDirectory(userData);
            _overlay.SetStatus("Đang dựng nhân WebView2...");
            var env = await CoreWebView2Environment.CreateAsync(null, userData, null);
            await _web.EnsureCoreWebView2Async(env);
            Logger.Write("webview ready at " + clock.ElapsedMilliseconds + "ms");

            var s = _web.CoreWebView2.Settings;
            s.AreDefaultContextMenusEnabled = false;
            s.AreDevToolsEnabled = false;
            s.IsStatusBarEnabled = false;
            s.IsZoomControlEnabled = false;
            s.AreBrowserAcceleratorKeysEnabled = false;
            s.IsPasswordAutosaveEnabled = false;

            _web.CoreWebView2.NewWindowRequested += (s2, e2) =>
            {
                e2.Handled = true;
                OpenExternal(e2.Uri);
            };
            _web.CoreWebView2.NavigationStarting += (s2, e2) =>
            {
                if (e2.Uri.StartsWith("http://127.0.0.1:", StringComparison.Ordinal) ||
                    e2.Uri.StartsWith("http://localhost:", StringComparison.Ordinal) ||
                    e2.Uri.StartsWith("about:", StringComparison.Ordinal)) return;
                e2.Cancel = true;
                OpenExternal(e2.Uri);
            };
            _web.CoreWebView2.NavigationCompleted += (s2, e2) =>
            {
                if (e2.IsSuccess)
                {
                    _overlay.Visible = false;
                    Logger.Write("navigated at " + clock.ElapsedMilliseconds + "ms");
                }
                else
                {
                    _overlay.Fail("Navigation failed: " + e2.WebErrorStatus);
                }
            };

            _overlay.SetStatus("Đang chờ lõi DEXS...");
            await backendTask;
            if (_closing || IsDisposed) return;
            if (port == 0)
            {
                _overlay.Fail(error ?? "Không khởi động được backend.");
                return;
            }

            _overlay.SetStatus("Đang tải giao diện...");
            _web.CoreWebView2.Navigate("http://127.0.0.1:" + port + "/#diagnose");
        }
        catch (Exception ex)
        {
            _overlay.Fail(ex.Message);
        }
    }

    private static void OpenExternal(string uri)
    {
        try { Process.Start(new ProcessStartInfo(uri) { UseShellExecute = true }); } catch { }
    }

    private void OnClosing(object sender, FormClosingEventArgs e)
    {
        _closing = true;
        try { _backend.Stop(); } catch { }
        try { _web.Dispose(); } catch { }
    }
}

static class Program
{
    private static Mutex _mutex;
    private static EventWaitHandle _activate;

    [STAThread]
    static void Main()
    {
        Native.SetProcessDPIAware();
        try { Native.SetCurrentProcessExplicitAppUserModelID("DEXS.PerformanceSuite"); } catch { }
        var root = ResolveRoot(Path.GetDirectoryName(Application.ExecutablePath));

        // One instance per session. A second launch wakes the first window.
        bool created;
        try
        {
            _mutex = new Mutex(true, "Local\\DEXS.Shell.v1", out created);
        }
        catch { created = false; }

        if (!created)
        {
            if (!WakeExisting())
                ActivateByProcessName();
            return;
        }

        try { _activate = new EventWaitHandle(false, EventResetMode.AutoReset, "Local\\DEXS.Shell.Activate.v1"); }
        catch { _activate = null; }

        // Elevate the whole shell once; the backend then inherits admin.
        if (!IsAdmin() && Environment.GetEnvironmentVariable("DEXS_NO_ELEVATE") != "1")
        {
            try
            {
                var psi = new ProcessStartInfo(Application.ExecutablePath)
                {
                    UseShellExecute = true,
                    Verb = "runas",
                    WorkingDirectory = root
                };
                Process.Start(psi);
                return;
            }
            catch
            {
                // UAC declined: continue read-only; the UI still works.
            }
        }

        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        Logger.Init(root);
        Logger.Write("shell start pid=" + Process.GetCurrentProcess().Id + " admin=" + IsAdmin());

        var backend = new BackendLauncher(root);
        var main = new MainForm(backend, root);

        if (_activate != null)
        {
            var waiter = new Thread(() =>
            {
                while (true)
                {
                    try
                    {
                        if (!_activate.WaitOne(500)) continue;
                        if (main.IsDisposed) return;
                        main.BeginInvoke(new Action(() =>
                        {
                            Native.ShowWindow(main.Handle, Native.SW_RESTORE);
                            Native.SetForegroundWindow(main.Handle);
                        }));
                    }
                    catch { return; }
                }
            });
            waiter.IsBackground = true;
            waiter.Start();
        }

        Application.Run(main);
    }

    private static bool IsAdmin()
    {
        try
        {
            using (var id = System.Security.Principal.WindowsIdentity.GetCurrent())
                return new System.Security.Principal.WindowsPrincipal(id)
                    .IsInRole(System.Security.Principal.WindowsBuiltInRole.Administrator);
        }
        catch { return false; }
    }

    // The exe lives in shell\ next to the app root; an installed copy may sit
    // anywhere, so walk up until server.js is found instead of trusting cwd.
    private static string ResolveRoot(string start)
    {
        var dir = start;
        for (int i = 0; i < 4 && !string.IsNullOrEmpty(dir); i++)
        {
            if (File.Exists(Path.Combine(dir, "server.js"))) return dir;
            try { dir = Path.GetDirectoryName(dir); } catch { break; }
        }
        return start;
    }

    private static bool WakeExisting()
    {
        try
        {
            using (var ev = EventWaitHandle.OpenExisting("Local\\DEXS.Shell.Activate.v1"))
            {
                ev.Set();
                return true;
            }
        }
        catch { return false; }
    }

    private static void ActivateByProcessName()
    {
        try
        {
            foreach (var p in Process.GetProcessesByName("DEXS"))
            {
                if (p.MainWindowHandle != IntPtr.Zero)
                {
                    Native.ShowWindow(p.MainWindowHandle, Native.SW_RESTORE);
                    Native.SetForegroundWindow(p.MainWindowHandle);
                    return;
                }
            }
        }
        catch { }
    }
}


