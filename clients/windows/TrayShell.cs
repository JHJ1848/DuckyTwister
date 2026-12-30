using System.Drawing.Drawing2D;
using System.Runtime.InteropServices;
using Microsoft.Win32;

namespace DuckyTwister.Windows;

internal sealed partial class DuckyTwisterForm
{
    [StructLayout(LayoutKind.Sequential)]
    private struct FlashInfo
    {
        public uint Size;
        public IntPtr Window;
        public uint Flags, Count, Timeout;
    }

    [DllImport("user32.dll")] private static extern bool FlashWindowEx(ref FlashInfo flash);

    private const int TrayMessage = 0x8056;
    private static readonly int TaskbarCreated = RegisterWindowMessage("TaskbarCreated");
    private static readonly int TaskbarButtonCreated = RegisterWindowMessage("TaskbarButtonCreated");
    private bool trayVisible;
    private Icon? trayIcon, avatarIcon;
    private int badge = -1;
    private bool darkBar;
    private ITaskbarList3? taskbar;
    private bool taskbarReady, overlayUnavailable, updatingOverlay, resetOverlay;

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct Notice
    {
        internal int Size;
        internal IntPtr Window;
        internal uint Id, Flags, Callback;
        internal IntPtr Icon;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] internal string Tip;
        internal uint State, StateMask;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)] internal string Body;
        internal uint Timeout;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 64)] internal string Title;
        internal uint InfoFlags;
        internal Guid Guid;
        internal IntPtr SenderIcon;
    }

    [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
    private static extern bool Shell_NotifyIcon(uint operation, ref Notice data);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int RegisterWindowMessage(string name);
    [DllImport("user32.dll")] private static extern bool DestroyIcon(IntPtr icon);

    private Notice ShellData(uint flags) => new()
    {
        Size = Marshal.SizeOf<Notice>(), Id = 1, Window = Handle, Flags = flags, Callback = TrayMessage,
        Icon = trayIcon?.Handle ?? IntPtr.Zero, Tip = "", Body = "", Title = ""
    };

    private static string Clean(string text, int max)
    {
        var clean = new string(text.Where(c => !char.IsControl(c)).Take(max).ToArray()).Trim();
        return clean.Length > 0 && char.IsHighSurrogate(clean[clean.Length - 1]) ? clean.Substring(0, clean.Length - 1) : clean;
    }

    private bool TrayMessageReceived(ref Message m)
    {
        if (quitting) return false;
        // Explorer can announce the button before the WebView initializes desktop preferences.
        if (TaskbarCreated != 0 && m.Msg == TaskbarCreated)
        {
            taskbarReady = overlayUnavailable = false;
            // COM calls can pump messages. Do not release an interface while it is in use.
            if (updatingOverlay) resetOverlay = true;
            else ReleaseTaskbar();
            trayVisible = false;
            RefreshTray();
            return false;
        }
        if (TaskbarButtonCreated != 0 && m.Msg == TaskbarButtonCreated)
        {
            taskbarReady = true;
            UpdateOverlay();
            return false;
        }
        if (preferenceFile == null) return false;
        if (m.Msg == 0x1a || m.Msg == 0x31a) { RefreshTray(); return false; }
        if (m.Msg == 0x0312 && m.WParam.ToInt32() == HotkeyId && bossKey)
        {
            if (Hidden) RestoreWindow(); else HideToTray(true);
            return true;
        }
        if (m.Msg != TrayMessage || m.WParam.ToInt64() != 1) return false;
        switch ((int)m.LParam.ToInt64() & 0xffff)
        {
            case 0x0202: RestoreWindow(); break;
            case 0x0205: ShowTrayMenu(); break;
            case 0x0405:
                long id = noticeId;
                RestoreWindow();
                if (id > 0) MenuAction("jump", id: id);
                break;
        }
        return true;
    }

    private static Icon CopyIcon(Bitmap bitmap)
    {
        IntPtr handle = bitmap.GetHicon();
        try { return (Icon)Icon.FromHandle(handle).Clone(); }
        finally { DestroyIcon(handle); }
    }

    private Icon DrawIcon(int count, bool dark)
    {
        using var canvas = new Bitmap(32, 32);
        using var g = Graphics.FromImage(canvas);
        g.SmoothingMode = SmoothingMode.AntiAlias;
        using var image = typeof(DuckyTwisterForm).Assembly.GetManifestResourceStream(dark ? "tray-dark.png" : "tray-light.png");
        if (image != null)
        {
            using var mark = new Bitmap(image);
            g.DrawImageUnscaled(mark, Point.Empty);
        }
        else g.DrawIcon(Icon ?? SystemIcons.Application, new Rectangle(0, 0, 32, 32));
        if (count > 0)
        {
            g.FillEllipse(Brushes.Crimson, 10, 9, 22, 23);
            using var font = new Font("Segoe UI", count >= 10 ? 12 : 15, FontStyle.Bold, GraphicsUnit.Pixel);
            using var format = new StringFormat { Alignment = StringAlignment.Center, LineAlignment = StringAlignment.Center };
            g.DrawString(count > 99 ? "99+" : count.ToString(), font, Brushes.White, new RectangleF(9, 8, 24, 24), format);
        }
        return CopyIcon(canvas);
    }

    private void RefreshTray()
    {
        if (!IsHandleCreated || preferenceFile == null || quitting) return;
        var dark = true;
        try
        {
            using var theme = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize");
            dark = !Equals(theme?.GetValue("SystemUsesLightTheme"), 1);
        }
        catch (Exception ex) when (PreferenceError(ex)) { }
        int count = privacy ? 0 : Math.Min(unread, 100);
        if (badge != count || dark != darkBar)
        {
            badge = count;
            darkBar = dark;
            var next = DrawIcon(count, dark);
            trayIcon?.Dispose();
            trayIcon = next;
            UpdateOverlay();
        }
        var data = ShellData(1 | 2 | 4);
        data.Tip = privacy ? Brand : Clean($"{Brand}  {account} · {words[8]} {unread}", 127);
        trayVisible = (trayVisible && Shell_NotifyIcon(1, ref data)) || Shell_NotifyIcon(0, ref data);
        if (!trayVisible && !Visible && !privacy && !quietTest) Show();
    }

    private void RemoveTray()
    {
        if (IsHandleCreated && trayVisible)
        {
            var data = ShellData(0);
            Shell_NotifyIcon(2, ref data);
        }
        trayVisible = false;
        avatarIcon?.Dispose();
        trayIcon?.Dispose();
        taskbarReady = false;
        if (updatingOverlay) resetOverlay = true;
        else ReleaseTaskbar();
    }

    private static Icon? Avatar(string url)
    {
        const string prefix = "data:image/png;base64,";
        if (!url.StartsWith(prefix, StringComparison.Ordinal) || url.Length > 44000) return null;
        try
        {
            var bytes = Convert.FromBase64String(url.Substring(prefix.Length));
            if (bytes.Length < 32 || bytes[0] != 137 || bytes[1] != 80 || bytes[2] != 78 || bytes[3] != 71 ||
                System.Net.IPAddress.NetworkToHostOrder(BitConverter.ToInt32(bytes, 16)) is < 1 or > 256 ||
                System.Net.IPAddress.NetworkToHostOrder(BitConverter.ToInt32(bytes, 20)) is < 1 or > 256) return null;
            using var stream = new MemoryStream(bytes);
            using var source = new Bitmap(stream);
            using var small = new Bitmap(source, 48, 48);
            return CopyIcon(small);
        }
        catch (Exception ex) when (ex is FormatException or ArgumentException or ExternalException or OutOfMemoryException) { return null; }
    }

    private void ClearNotice()
    {
        notificationTimer.Stop();
        pendingNotice = null;
        if (noticeId != 0 && trayVisible)
        {
            var data = ShellData(16);
            Shell_NotifyIcon(1, ref data);
        }
        noticeId = 0;
        avatarIcon?.Dispose();
        avatarIcon = null;
    }

    private void ShowNotice()
    {
        var item = pendingNotice;
        ClearNotice();
        if (item == null || FocusedHere || !notifications || dnd || !trayVisible ||
            !item.TryGetValue("id", out var key) || !long.TryParse(key?.ToString(), out var id) || id < 1) return;
        var hide = privacy || Flag(item, "private", false);
        var data = ShellData(16);
        data.Timeout = 6000;
        data.Title = hide ? Brand : Clean((Flag(item, "mention", false) ? "@ " : "") + Field(item, "sender", Brand), 63);
        data.Body = hide ? words[9] : Clean(Field(item, "summary", words[9]), 215);
        if (data.Body.Length == 0) data.Body = words[9];
        if (unread > 1 && !privacy) data.Body += "\n" + words[8] + " " + unread;
        avatarIcon = hide ? null : Avatar(Field(item, "avatar"));
        data.SenderIcon = avatarIcon?.Handle ?? trayIcon!.Handle;
        data.InfoFlags = 4 | 16 | 32 | 128; // Custom icon, quiet sound, large icon, respect Windows quiet time.
        if (Shell_NotifyIcon(1, ref data)) noticeId = id;
        if (Visible && ShowInTaskbar && !privacy)
        {
            var flash = new FlashInfo { Size = (uint)Marshal.SizeOf<FlashInfo>(), Window = Handle, Flags = 2, Count = 2 };
            FlashWindowEx(ref flash);
        }
    }

    // The taskbar overlay is optional. Keep the tray, window and WebView independent of shell COM.
    private static void ReleaseShellObject(object? value)
    {
        if (value == null) return;
        try { Marshal.ReleaseComObject(value); }
        catch (Exception) { /* A disconnected Explorer may already have invalidated the RCW. */ }
    }

    private void ReleaseTaskbar()
    {
        var previous = taskbar;
        taskbar = null;
        ReleaseShellObject(previous);
    }

    private void UpdateOverlay()
    {
        if (!taskbarReady || overlayUnavailable || updatingOverlay || quietTest || quitting ||
            badge < 0 || !ShowInTaskbar || !IsHandleCreated || !Visible) return;
        updatingOverlay = true;
        object? pending = null;
        try
        {
            if (taskbar == null)
            {
                var type = Type.GetTypeFromCLSID(new Guid("56FDF344-FD6D-11D0-958A-006097C9A090"), true);
                pending = Activator.CreateInstance(type);
                var created = (ITaskbarList3)pending;
                if (created.HrInit() < 0) { overlayUnavailable = true; return; }
                if (!taskbarReady || resetOverlay || quitting) return;
                taskbar = created;
                pending = null;
            }
            var icon = badge > 0 ? trayIcon?.Handle ?? IntPtr.Zero : IntPtr.Zero;
            if (taskbar.SetOverlayIcon(Handle, icon, words[8] + " " + badge) < 0)
                overlayUnavailable = true;
        }
        catch (Exception)
        {
            // QueryInterface can surface E_NOINTERFACE as InvalidCastException. Do not retry on every unread change.
            overlayUnavailable = true;
        }
        finally
        {
            ReleaseShellObject(pending);
            if (overlayUnavailable || resetOverlay) ReleaseTaskbar();
            updatingOverlay = false;
            if (resetOverlay)
            {
                resetOverlay = overlayUnavailable = false;
                if (taskbarReady && !quitting && IsHandleCreated)
                {
                    try { BeginInvoke((Action)UpdateOverlay); }
                    catch (InvalidOperationException) { /* The window closed during the restart. */ }
                }
            }
        }
    }

    // ShObjIdl_core.h: include inherited ITaskbarList and ITaskbarList2 slots.
    // IUnknown occupies slots 0–2, HrInit is 3 and SetOverlayIcon is 18.
    [ComImport, Guid("EA1AFB91-9E28-4B86-90E9-9E9F8A5EEFAF"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface ITaskbarList3
    {
        [PreserveSig] int HrInit();
        [PreserveSig] int AddTab(IntPtr window);
        [PreserveSig] int DeleteTab(IntPtr window);
        [PreserveSig] int ActivateTab(IntPtr window);
        [PreserveSig] int SetActiveAlt(IntPtr window);
        [PreserveSig] int MarkFullscreenWindow(IntPtr window, [MarshalAs(UnmanagedType.Bool)] bool fullscreen);
        [PreserveSig] int SetProgressValue(IntPtr window, ulong completed, ulong total);
        [PreserveSig] int SetProgressState(IntPtr window, uint flags);
        [PreserveSig] int RegisterTab(IntPtr tab, IntPtr parent);
        [PreserveSig] int UnregisterTab(IntPtr tab);
        [PreserveSig] int SetTabOrder(IntPtr tab, IntPtr before);
        [PreserveSig] int SetTabActive(IntPtr tab, IntPtr parent, uint reserved);
        [PreserveSig] int ThumbBarAddButtons(IntPtr window, uint count, IntPtr buttons);
        [PreserveSig] int ThumbBarUpdateButtons(IntPtr window, uint count, IntPtr buttons);
        [PreserveSig] int ThumbBarSetImageList(IntPtr window, IntPtr images);
        [PreserveSig] int SetOverlayIcon(IntPtr window, IntPtr icon, [MarshalAs(UnmanagedType.LPWStr)] string description);
    }
}
