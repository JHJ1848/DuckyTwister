using Microsoft.Win32;
using System.Runtime.InteropServices;
using System.Web.Script.Serialization;
using Timer = System.Windows.Forms.Timer;

namespace DuckyTwister.Windows;

internal sealed partial class DuckyTwisterForm
{
    private const string TrayPrefix = "ducky:tray:";
    private const int HotkeyId = 401;
    private readonly bool quietTest = Environment.GetEnvironmentVariable("DUCKYTWISTER_TEST_NO_NOTIFICATIONS") == "1";
    private readonly JavaScriptSerializer json = new() { MaxJsonLength = 65536, RecursionLimit = 5 };
    private string language = DesktopText.Language(null), account = "", closeMode = "tray";
    private string[] words = DesktopText.Words(DesktopText.Language(null));
    private string? preferenceFile;
    private bool startHidden, bossKey, autoStart, privacy, online, dnd, quitting, exitPending;
    private bool restoreBounds = true, notifications = true;
    private int unread;
    private FormWindowState restoreState = FormWindowState.Normal;
    private readonly Timer closeTimer = new() { Interval = 2000 };
    private readonly Timer notificationTimer = new() { Interval = 450 };
    private Dictionary<string, object>? pendingNotice;
    private long noticeId;
    private string Brand => DesktopText.Brand(language);
    private bool Hidden => !Visible || WindowState == FormWindowState.Minimized;
    private bool FocusedHere => !Hidden && Form.ActiveForm == this;

    private static bool Flag(Dictionary<string, object> input, string key, bool fallback) =>
        input.TryGetValue(key, out var value) && value is bool b ? b : fallback;

    private static string Field(Dictionary<string, object> input, string key, string fallback = "") =>
        input.TryGetValue(key, out var value) && value is string text ? text : fallback;

    private void InitializeDesktop(string profile)
    {
        if (preferenceFile != null) return;
        preferenceFile = Path.Combine(Path.GetDirectoryName(profile)!, "desktop.json");
        try
        {
            if (File.Exists(preferenceFile) && new FileInfo(preferenceFile).Length <= 4096 &&
                (File.GetAttributes(preferenceFile) & FileAttributes.ReparsePoint) == 0)
            {
                var prefs = json.Deserialize<Dictionary<string, object>>(File.ReadAllText(preferenceFile));
                if (prefs != null) UpdateSettings(prefs, true);
            }
            autoStart = !quietTest && Instance.StartsAutomatically(AppContext.BaseDirectory);
        }
        catch (Exception ex) when (PreferenceError(ex)) { }
        Text = Brand;
        closeTimer.Tick += (_, _) => FinishExit();
        notificationTimer.Tick += (_, _) => ShowNotice();
        Activated += (_, _) => { if (FocusedHere) ClearNotice(); PublishDesktop(); };
        Deactivate += (_, _) => PublishDesktop();
        VisibleChanged += (_, _) => { PublishDesktop(); if (Visible) UpdateOverlay(); };
        var previousState = WindowState;
        Resize += (_, _) =>
        {
            if (WindowState == previousState) return;
            if (WindowState == FormWindowState.Minimized) restoreState = previousState;
            previousState = WindowState;
            PublishDesktop();
        };
        RefreshTray();
        if (startHidden && trayVisible) Hide();
    }

    private static bool PreferenceError(Exception ex) => ex is IOException or UnauthorizedAccessException
        or System.Security.SecurityException or InvalidOperationException or ArgumentException or FormatException;

    private void UpdateSettings(Dictionary<string, object> input, bool loading)
    {
        startHidden = Flag(input, "startHidden", startHidden);
        restoreBounds = Flag(input, "restoreBounds", restoreBounds);
        var close = Field(input, "closeMode");
        if (close is "tray" or "ask" or "exit") closeMode = close;
        var hot = Flag(input, "bossKey", bossKey);
        if (!quietTest && hot != bossKey)
        {
            if (!hot) { UnregisterHotKey(Handle, HotkeyId); bossKey = false; }
            else if (RegisterHotKey(Handle, HotkeyId, 0x4003, (uint)Keys.D)) bossKey = true;
            else if (!loading) MessageBox.Show(this, words[12], Brand, MessageBoxButtons.OK, MessageBoxIcon.Information);
        }
        if (!loading && !quietTest && Flag(input, "autoStart", autoStart) != autoStart)
        {
            Instance.SetAutoStart(AppContext.BaseDirectory, !autoStart);
            autoStart = Instance.StartsAutomatically(AppContext.BaseDirectory);
        }
    }

    private void SaveDesktop()
    {
        if (preferenceFile == null) return;
        if (File.Exists(preferenceFile) && (File.GetAttributes(preferenceFile) & FileAttributes.ReparsePoint) != 0)
            throw new IOException();
        File.WriteAllText(preferenceFile, json.Serialize(new { closeMode, startHidden, restoreBounds, bossKey }));
    }

    private void HandleTrayCommand(string payload)
    {
        if (quitting || IsDisposed || Disposing) return;
        try
        {
            var input = json.Deserialize<Dictionary<string, object>>(payload);
            if (input == null) return;
            switch (Field(input, "action"))
            {
                case "get": PublishDesktop(); break;
                case "settings":
                    UpdateSettings(input, false);
                    SaveDesktop();
                    PublishDesktop();
                    break;
                case "state":
                    var nextLanguage = DesktopText.Language(Field(input, "lang", language));
                    if (nextLanguage != language)
                    {
                        language = nextLanguage;
                        words = DesktopText.Words(language);
                        Text = Brand;
                    }
                    var nextAccount = Clean(Field(input, "account", account), 50);
                    if (account != nextAccount) ClearNotice();
                    account = nextAccount;
                    online = Flag(input, "online", online) && account != "";
                    notifications = Flag(input, "notifications", notifications);
                    dnd = Flag(input, "dnd", dnd);
                    if (input.TryGetValue("unread", out var n) && n is int count) unread = Math.Max(0, count);
                    if (!notifications || dnd || account == "" || unread == 0) ClearNotice();
                    RefreshTray();
                    break;
                case "notify":
                    if (!quietTest && notifications && !dnd && account != "" && !FocusedHere)
                    {
                        pendingNotice = input;
                        notificationTimer.Start();
                    }
                    break;
                case "readyToExit": if (exitPending) FinishExit(); break;
            }
        }
        catch (Exception ex) when (PreferenceError(ex))
        {
            PublishDesktop();
            if (!quietTest && Visible && (ex is IOException or UnauthorizedAccessException or System.Security.SecurityException))
                MessageBox.Show(this, words[11], Brand, MessageBoxButtons.OK, MessageBoxIcon.Warning);
        }
    }

    private void PublishDesktop()
    {
        if (preferenceFile == null) return;
        PostDesktop(new { type = "ducky:tray", action = "state", autoStart, startHidden, restoreBounds,
            closeMode, bossKey, privacy, hidden = Hidden, focused = FocusedHere });
    }

    private void PostDesktop(object message)
    {
        if (bridge == null || IsDisposed || Disposing || quitting) return;
        try { if (IsAppUrl(bridge.Source)) bridge.PostWebMessageAsJson(json.Serialize(message)); }
        catch (Exception ex) when (ex is COMException or InvalidOperationException) { }
    }

    private void MenuAction(string action, bool value = false, long id = 0) =>
        PostDesktop(new { type = "ducky:tray", action, value, id });

    internal void RestoreWindow()
    {
        if (quitting || IsDisposed || Disposing) return;
        privacy = false;
        ClearNotice();
        var desiredState = restoreState;
        if (WindowState == FormWindowState.Minimized) WindowState = desiredState;
        if (!Visible) Show();
        // The native HWND may still be iconic when shown even if WinForms reported Normal while hidden.
        if (WindowState == FormWindowState.Minimized || IsIconic(Handle)) WindowState = desiredState;
        if (!quietTest) { Activate(); BringToFront(); SetForegroundWindow(Handle); }
        RefreshTray();
        PublishDesktop();
    }

    private void HideToTray(bool privateMode)
    {
        if (!trayVisible) RefreshTray();
        if (!trayVisible) { WindowState = FormWindowState.Minimized; return; }
        if (mode == "plaza") SavePlazaSize();
        privacy = privateMode;
        if (privateMode) ClearNotice();
        Hide();
        // Do not make WebView2 present a minimized surface before restoring its real bounds.
        if (WindowState == FormWindowState.Minimized) WindowState = restoreState;
        RefreshTray();
        PublishDesktop();
    }

    private void ShowTrayMenu()
    {
        var menu = new ContextMenuStrip { ShowImageMargin = false, ShowCheckMargin = true };
        menu.Closed += (_, _) => menu.Dispose();
        menu.Items.Add(Brand).Enabled = false;
        var status = menu.Items.Add((dnd ? "☾ " : "● ") + words[online ? 0 : 1]);
        status.ForeColor = online ? Color.SeaGreen : Color.Gray;
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add(words[2], null, (_, _) => RestoreWindow());
        var notify = new ToolStripMenuItem(words[3]) { Checked = notifications };
        notify.Click += (_, _) => MenuAction("notifications", !notifications);
        notify.Enabled = account != "";
        menu.Items.Add(notify);
        var quiet = new ToolStripMenuItem(words[4]) { Checked = dnd };
        quiet.Click += (_, _) => MenuAction("dnd", !dnd);
        quiet.Enabled = account != "";
        menu.Items.Add(quiet);
        menu.Items.Add(words[5], null, (_, _) => { RestoreWindow(); MenuAction("settings"); }).Enabled = account != "";
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add(words[6], null, (_, _) => { RestoreWindow(); MenuAction("logout"); }).Enabled = account != "";
        menu.Items.Add(words[7], null, (_, _) => RequestExit());
        SetForegroundWindow(Handle);
        menu.Show(Cursor.Position);
    }

    internal void RequestExit()
    {
        if (quitting || exitPending || IsDisposed) return;
        exitPending = true;
        closeTimer.Start();
        MenuAction("prepareExit");
    }

    private System.Diagnostics.Process? browserProcess;

    internal void WaitForBrowser()
    {
        if (browserProcess == null) return;
        try { browserProcess.WaitForExit(5000); }
        catch (Exception ex) when (ex is InvalidOperationException or System.ComponentModel.Win32Exception) { }
        finally { browserProcess.Dispose(); }
    }

    private void FinishExit()
    {
        if (quitting) return;
        closeTimer.Stop();
        try
        {
            if (bridge != null)
                browserProcess = System.Diagnostics.Process.GetProcessById((int)bridge.BrowserProcessId);
        }
        catch (Exception ex) when (ex is COMException or InvalidOperationException or ArgumentException or System.ComponentModel.Win32Exception) { }
        quitting = true;
        Close();
    }

    private bool HandleUserClose()
    {
        if (quitting || preferenceFile == null) return false;
        if (exitPending) return true;
        var choice = closeMode == "ask"
            ? MessageBox.Show(this, words[10], Brand, MessageBoxButtons.YesNoCancel, MessageBoxIcon.Question)
            : closeMode == "tray" ? DialogResult.Yes : DialogResult.No;
        if (choice == DialogResult.Yes) HideToTray(false);
        if (choice == DialogResult.No) RequestExit();
        return true;
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing && !IsDisposed)
        {
            quitting = true;
            updateCancellation?.Cancel();
            AbortSave();
            closeTimer.Dispose();
            notificationTimer.Dispose();
            if (IsHandleCreated && bossKey) UnregisterHotKey(Handle, HotkeyId);
            RemoveTray();
        }
        base.Dispose(disposing);
    }

    [DllImport("user32.dll")] private static extern bool RegisterHotKey(IntPtr hwnd, int id, uint modifiers, uint key);
    [DllImport("user32.dll")] private static extern bool UnregisterHotKey(IntPtr hwnd, int id);
    [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr hwnd);
    [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr hwnd);
}
