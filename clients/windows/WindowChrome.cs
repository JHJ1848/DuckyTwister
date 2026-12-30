using System.Runtime.InteropServices;
using Microsoft.Web.WebView2.Core;

namespace DuckyTwister.Windows;

internal sealed partial class DuckyTwisterForm
{
    private const int WmNcCalcSize = 0x0083, WmNcHitTest = 0x0084, WmNcButtonDown = 0x00A1;
    private const int WmGetMinMaxInfo = 0x0024, WmDpiChanged = 0x02E0;
    private const int ThickFrame = 0x40000, SysMenu = 0x80000, MinBox = 0x20000, MaxBox = 0x10000;
    private const string Prefix = "ducky:window:";
    private string mode = "login";
    private string? plazaPreference;
    private bool nativeDrag;
    private bool? lastMaximized;
    private CoreWebView2? bridge;

    // Retain the OS sizing, snap, Alt+F4 and maximize behavior without drawing
    // the standard caption. WebView2 handles the page's CSS app-region hit tests.
    protected override CreateParams CreateParams
    {
        get
        {
            var parameters = base.CreateParams;
            parameters.Style &= ~0x00C00000; // WS_CAPTION
            parameters.Style |= ThickFrame | SysMenu | MinBox | MaxBox;
            return parameters;
        }
    }

    protected override void OnHandleCreated(EventArgs e)
    {
        base.OnHandleCreated(e);
        if (RecreatingHandle) return;
        SetLayout("login", initial: true);
        int rounded = 2;
        // Older DWM implementations simply reject this optional Windows 11 hint.
        DwmSetWindowAttribute(Handle, 33, ref rounded, sizeof(int));
    }

    private void ConfigureChrome(CoreWebView2 core, string profile)
    {
        bridge = core;
        plazaPreference = Path.Combine(Path.GetDirectoryName(profile)!, "plaza-window.txt");
        core.Settings.AreHostObjectsAllowed = false;
        core.Settings.IsWebMessageEnabled = true;
        try
        {
            core.Settings.IsNonClientRegionSupportEnabled = true;
            nativeDrag = core.Settings.IsNonClientRegionSupportEnabled;
        }
        catch (NotImplementedException) { nativeDrag = false; }

        // Only subscribe to the top-level document. No CoreWebView2Frame bridge.
        core.WebMessageReceived += (_, e) =>
        {
            if (!IsAppUrl(e.Source) || !IsAppUrl(core.Source)) return;
            string message;
            try { message = e.TryGetWebMessageAsString(); }
            catch (Exception ex) when (ex is ArgumentException or COMException) { return; }
            if (message != null && message.Length <= 360000 && message.StartsWith(VaultPrefix, StringComparison.Ordinal))
            {
                BeginInvoke((Action)(() =>
                {
                    if (!IsDisposed && !Disposing && IsAppUrl(core.Source)) ReceiveVault(message.Substring(VaultPrefix.Length));
                }));
                return;
            }
            if (message != null && message.Length <= 200000 && (message.StartsWith(FilePrefix, StringComparison.Ordinal)
                || message.StartsWith(UpdatePrefix, StringComparison.Ordinal)))
            {
                BeginInvoke((Action)(() =>
                {
                    if (!IsDisposed && !Disposing && IsAppUrl(core.Source)) ReceiveTransfer(message);
                }));
                return;
            }
            if (message != null && message.Length <= 65536 && message.StartsWith(TrayPrefix, StringComparison.Ordinal))
            {
                BeginInvoke((Action)(() =>
                {
                    if (!IsDisposed && !Disposing && IsAppUrl(core.Source)) HandleTrayCommand(message.Substring(TrayPrefix.Length));
                }));
                return;
            }
            if (message == null || message.Length > 40 || !message.StartsWith(Prefix, StringComparison.Ordinal)) return;
            var command = message.Substring(Prefix.Length);
            // Do not enter a modal Win32 move/size loop from a WebView2 callback.
            BeginInvoke((Action)(() =>
            {
                if (!IsDisposed && !Disposing && IsAppUrl(core.Source)) HandleWindowCommand(command);
            }));
        };
    }

    private async Task OpenMicrophoneSettings()
    {
        try
        {
            // Forget a remembered WebView denial. The next recording still requires normal user consent.
            if (bridge != null && IsAppUrl(bridge.Source))
                await bridge.Profile.SetPermissionStateAsync(CoreWebView2PermissionKind.Microphone,
                    "https://" + Host, CoreWebView2PermissionState.Default);
        }
        catch (Exception ex) when (ex is COMException or NotImplementedException or InvalidOperationException or ArgumentException) { }
        if (IsDisposed || !FocusedHere) return;
        try
        {
            System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo("ms-settings:privacy-microphone") { UseShellExecute = true });
        }
        catch (System.ComponentModel.Win32Exception) { }
        catch (InvalidOperationException) { }
    }

    private void HandleWindowCommand(string command)
    {
        switch (command)
        {
            case "state": PublishState(force: true); return;
            case "login": case "register": case "recover": case "plaza":
                SetLayout(command, initial: false);
                return;
        }
        if (!Visible) return;
        switch (command)
        {
            case "microphoneSettings" when FocusedHere: _ = OpenMicrophoneSettings(); break;
            case "minimize": WindowState = FormWindowState.Minimized; break;
            case "maximize":
                WindowState = WindowState == FormWindowState.Maximized ? FormWindowState.Normal : FormWindowState.Maximized;
                break;
            case "exitUpgrade":
                updateCancellation?.Cancel();
                RequestExit(); // The upgrade page must exit even when the normal close action hides to tray.
                break;
            case "close": Close(); break;
            case "drag" when !nativeDrag: BeginNativeMove(2); break;
            default:
                int hit = command switch
                {
                    "resize-w" => 10, "resize-e" => 11, "resize-n" => 12, "resize-nw" => 13,
                    "resize-ne" => 14, "resize-s" => 15, "resize-sw" => 16, "resize-se" => 17, _ => 0
                };
                if (hit != 0 && WindowState == FormWindowState.Normal) BeginNativeMove(hit);
                break;
        }
    }

    private void BeginNativeMove(int hit)
    {
        var screen = Cursor.Position;
        var point = PointToClient(screen);
        if ((MouseButtons & MouseButtons.Left) == 0 || !ClientRectangle.Contains(point)) return;
        if (hit != 2 && Edge(point, ClientSize, ScalePixels(12, Dpi(Handle))) == 0) return;
        ReleaseCapture();
        SendMessage(Handle, WmNcButtonDown, (IntPtr)hit, (IntPtr)((screen.Y << 16) | (screen.X & 0xffff)));
    }

    protected override void OnResize(EventArgs e)
    {
        base.OnResize(e);
        PublishState(force: false);
    }

    private void PublishState(bool force)
    {
        if (bridge == null || Disposing || IsDisposed || WindowState == FormWindowState.Minimized) return;
        bool maximized = WindowState == FormWindowState.Maximized;
        if (!force && lastMaximized == maximized) return;
        try
        {
            if (!IsAppUrl(bridge.Source)) return;
            bridge.PostWebMessageAsJson("{\"type\":\"ducky:window\",\"maximized\":" +
                (maximized ? "true" : "false") + ",\"nativeDrag\":" + (nativeDrag ? "true" : "false") + "}");
            lastMaximized = maximized;
        }
        catch (Exception ex) when (ex is InvalidOperationException or COMException) { /* Controller is closing. */ }
    }

    private void SetLayout(string page, bool initial)
    {
        if (!initial && mode == page) return;
        if (mode == "plaza") SavePlazaSize();
        mode = page;
        if (WindowState == FormWindowState.Maximized) WindowState = FormWindowState.Normal;
        savedCenter = null;
        var desired = page switch
        {
            "register" => new Size(900, 680),
            "recover" => new Size(840, 568),
            "plaza" => ReadPlazaSize(),
            _ => new Size(820, 512)
        };
        var area = Screen.FromHandle(Handle).WorkingArea;
        var center = initial ? new Point(area.Left + area.Width / 2, area.Top + area.Height / 2) :
            new Point(Left + Width / 2, Top + Height / 2);
        if (savedCenter is Point previous && Screen.AllScreens.Any(s => s.WorkingArea.Contains(previous)))
        {
            center = previous;
            area = Screen.FromPoint(previous).WorkingArea;
        }
        Bounds = Fit(area, center, desired, Dpi(Handle));
    }

    private static Rectangle Fit(Rectangle area, Point center, Size desired, int dpi)
    {
        int width = Math.Min(area.Width, ScalePixels(desired.Width, dpi));
        int height = Math.Min(area.Height, ScalePixels(desired.Height, dpi));
        int left = Math.Max(area.Left, Math.Min(area.Right - width, center.X - width / 2));
        int top = Math.Max(area.Top, Math.Min(area.Bottom - height, center.Y - height / 2));
        return new Rectangle(left, top, width, height);
    }

    protected override void OnFormClosing(FormClosingEventArgs e)
    {
        if (e.CloseReason == CloseReason.UserClosing && HandleUserClose()) { e.Cancel = true; return; }
        if (mode == "plaza") SavePlazaSize();
        bridge = null;
        base.OnFormClosing(e);
    }

    private Point? savedCenter;

    private Size ReadPlazaSize()
    {
        try
        {
            if (restoreBounds && plazaPreference != null && File.Exists(plazaPreference))
            {
                var values = File.ReadAllText(plazaPreference).Split(',');
                if (values.Length == 4 && int.TryParse(values[2], out int x) && int.TryParse(values[3], out int y))
                    savedCenter = new Point(x, y);
                if (values.Length is 2 or 4 && int.TryParse(values[0], out int width) && int.TryParse(values[1], out int height) &&
                    width is >= 760 and <= 8192 && height is >= 520 and <= 8192) return new Size(width, height);
            }
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException) { }
        return new Size(1120, 744);
    }

    private void SavePlazaSize()
    {
        if (plazaPreference == null || !restoreBounds) return;
        var saved = WindowState == FormWindowState.Normal ? Bounds : RestoreBounds;
        var size = saved.Size;
        int dpi = Dpi(Handle);
        try
        {
            if (File.Exists(plazaPreference) && (File.GetAttributes(plazaPreference) & FileAttributes.ReparsePoint) != 0) return;
            File.WriteAllText(plazaPreference, $"{(int)Math.Round(size.Width * 96d / dpi)},{(int)Math.Round(size.Height * 96d / dpi)},{saved.Left + saved.Width / 2},{saved.Top + saved.Height / 2}");
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException) { }
    }

    private static int Edge(Point p, Size bounds, int border)
    {
        bool left = p.X < border, right = p.X >= bounds.Width - border;
        if (p.Y < border) return left ? 13 : right ? 14 : 12;
        if (p.Y >= bounds.Height - border) return left ? 16 : right ? 17 : 15;
        return left ? 10 : right ? 11 : 0;
    }

    protected override void WndProc(ref Message m)
    {
        if (TrayMessageReceived(ref m)) return;
        switch (m.Msg)
        {
            case WmNcCalcSize:
                m.Result = IntPtr.Zero;
                return;
            case WmGetMinMaxInfo:
                base.WndProc(ref m);
                var info = Marshal.PtrToStructure<MinMaxInfo>(m.LParam);
                var screen = Screen.FromHandle(m.HWnd);
                var area = screen.WorkingArea;
                info.MaxPosition = new Point(area.X - screen.Bounds.X, area.Y - screen.Bounds.Y);
                info.MaxSize = new Point(area.Width, area.Height);
                int dpi = Dpi(m.HWnd);
                info.MinTrack = new Point(Math.Min(area.Width, ScalePixels(mode == "plaza" ? 760 : 640, dpi)),
                    Math.Min(area.Height, ScalePixels(mode == "plaza" ? 520 : 420, dpi)));
                Marshal.StructureToPtr(info, m.LParam, false);
                m.Result = IntPtr.Zero;
                return;
            case WmNcHitTest when WindowState == FormWindowState.Normal:
                var point = PointToClient(new Point(unchecked((int)m.LParam.ToInt64())));
                int hit = Edge(point, ClientSize, ScalePixels(5, Dpi(m.HWnd)));
                if (hit == 0) break;
                m.Result = (IntPtr)hit;
                return;
            case WmDpiChanged:
                var suggested = Marshal.PtrToStructure<NativeRect>(m.LParam);
                base.WndProc(ref m);
                if (WindowState == FormWindowState.Normal)
                    Bounds = Rectangle.FromLTRB(suggested.Left, suggested.Top, suggested.Right, suggested.Bottom);
                return;
        }
        base.WndProc(ref m);
    }

    private static int ScalePixels(int value, int dpi) => (value * dpi + 48) / 96;

    private static int Dpi(IntPtr hwnd)
    {
        try { return GetDpiForWindow(hwnd) is > 0 and var value ? value : 96; }
        catch (EntryPointNotFoundException) { return 96; }
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct MinMaxInfo { public Point Reserved, MaxSize, MaxPosition, MinTrack, MaxTrack; }
    [StructLayout(LayoutKind.Sequential)]
    private struct NativeRect { public int Left, Top, Right, Bottom; }

    [DllImport("user32.dll")] private static extern bool ReleaseCapture();
    [DllImport("user32.dll")] private static extern IntPtr SendMessage(IntPtr hwnd, int msg, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll")] private static extern int GetDpiForWindow(IntPtr hwnd);
    [DllImport("dwmapi.dll")] private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attribute, ref int value, int size);
}
