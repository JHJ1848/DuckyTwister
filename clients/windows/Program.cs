using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
using System.Diagnostics;

namespace DuckyTwister.Windows;

internal static class Program
{
    [STAThread]
    private static void Main()
    {
        using var gate = new InstanceGate(AppContext.BaseDirectory, activate: true);
        if (!gate.IsOwner) return;
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        using var window = new DuckyTwisterForm();
        void Dispatch(Action action)
        {
            try { window.BeginInvoke(action); }
            catch (InvalidOperationException) { /* The window already closed. */ }
        }
        window.Shown += (_, _) =>
        {
            gate.Listen(() => Dispatch(window.RestoreWindow));
            gate.ListenForExit(() => Dispatch(window.RequestExit));
        };
        Application.Run(window);
        window.WaitForBrowser();
    }
}

internal sealed partial class DuckyTwisterForm : Form
{
    private const string Host = "app.duckytwister.local";
    private const string StartUrl = "https://app.duckytwister.local/index.html?native=windows";
    private readonly WebView2 view = new() { Dock = DockStyle.Fill, AllowExternalDrop = true };
    private readonly Action<Uri> openExternalUri;

    internal DuckyTwisterForm(Action<Uri>? openExternalUri = null)
    {
        this.openExternalUri = openExternalUri ?? OpenInDefaultBrowser;
        Text = Brand; // Accessible taskbar / Alt+Tab name only.
        FormBorderStyle = FormBorderStyle.None;
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath) ?? SystemIcons.Application;
        StartPosition = FormStartPosition.CenterScreen;
        AutoScaleMode = AutoScaleMode.None;
        ClientSize = new Size(820, 512);
        BackColor = Color.FromArgb(23, 23, 23);
        view.DefaultBackgroundColor = BackColor;
        Controls.Add(view);
        Shown += async (_, _) => await InitializeWebViewAsync();
    }

    private async Task InitializeWebViewAsync()
    {
        try
        {
            var profile = Instance.Profile(AppContext.BaseDirectory, Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData));
            await LoadSiteAsync(profile);
        }
        catch (WebView2RuntimeNotFoundException)
        {
            ShowStartupError(
                words[15] + "\n\nhttps://developer.microsoft.com/microsoft-edge/webview2/");
        }
        catch (Exception ex)
        {
            ShowStartupError(words[15] + "\n\n" + ex.Message);
        }
    }

    internal async Task LoadSiteAsync(string profile)
    {
        var siteRoot = Path.Combine(AppContext.BaseDirectory, "site");
        if (!File.Exists(Path.Combine(siteRoot, "index.html")))
            throw new FileNotFoundException("安装包中缺少网页文件 index.html。");
        Directory.CreateDirectory(profile);
        InitializeDesktop(profile);
        CoreWebView2Environment.GetAvailableBrowserVersionString();
        // An inherited WebView2 override must not merge independent sign-ins.
        Environment.SetEnvironmentVariable("WEBVIEW2_USER_DATA_FOLDER", null);
        var environment = await CoreWebView2Environment.CreateAsync(userDataFolder: profile);
        if (!StringComparer.OrdinalIgnoreCase.Equals(Instance.Canonical(environment.UserDataFolder), Instance.Canonical(profile)))
            throw new InvalidOperationException("WebView2 资料目录被系统策略重定向，已停止以免混用账号。");
        if (IsDisposed) return;
        await view.EnsureCoreWebView2Async(environment);
        if (IsDisposed) return;
        var core = view.CoreWebView2;
        core.SetVirtualHostNameToFolderMapping(Host, siteRoot, CoreWebView2HostResourceAccessKind.DenyCors);
        ConfigureChrome(core, profile);
        core.Settings.AreDefaultContextMenusEnabled = true;
        core.Settings.AreDevToolsEnabled = false;
        core.Settings.IsStatusBarEnabled = false;
        core.Settings.IsZoomControlEnabled = true;
        core.PermissionRequested += (_, e) =>
        {
            // Keep the WebView2 consent prompt for intentional recordings on the packaged page.
            if (e.PermissionKind == CoreWebView2PermissionKind.Microphone &&
                (!e.IsUserInitiated || !IsAppUrl(core.Source) || (!ContainsFocus && !FocusedHere) ||
                 !Uri.TryCreate(e.Uri, UriKind.Absolute, out var source) || source.Scheme != Uri.UriSchemeHttps ||
                 !source.IsDefaultPort || source.Host != Host || source.UserInfo.Length != 0))
            {
                e.SavesInProfile = false;
                e.State = CoreWebView2PermissionState.Deny;
            }
            if (e.PermissionKind == CoreWebView2PermissionKind.Camera)
                e.State = CoreWebView2PermissionState.Deny;
        };
        core.NavigationStarting += (_, e) => e.Cancel = !IsAppUrl(e.Uri);
        core.FrameNavigationStarting += (_, e) => e.Cancel = true;
        core.NewWindowRequested += (_, e) =>
        {
            e.Handled = true;
            TryOpenExternalLink(e.Uri, e.IsUserInitiated);
        };
        core.ProcessFailed += (_, _) => Text = Brand + " — " + words[16];
        view.Source = new Uri(StartUrl);
    }

    internal bool TryOpenExternalLink(string value, bool isUserInitiated)
    {
        if (!isUserInitiated || !Uri.TryCreate(value, UriKind.Absolute, out var uri) ||
            !uri.IsWellFormedOriginalString() || uri.Host.Length == 0 ||
            !string.IsNullOrEmpty(uri.UserInfo) ||
            (uri.Scheme != Uri.UriSchemeHttp && uri.Scheme != Uri.UriSchemeHttps))
            return false;

        try
        {
            openExternalUri(uri);
            return true;
        }
        catch (Exception)
        {
            return false;
        }
    }

    private static void OpenInDefaultBrowser(Uri uri)
    {
        // Use the Windows URL association directly; never invoke a command interpreter.
        Process.Start(new ProcessStartInfo
        {
            FileName = uri.AbsoluteUri,
            UseShellExecute = true,
            Verb = "open"
        });
    }

    private void ShowStartupError(string message)
    {
        quitting = true;
        view.Visible = false;
        MessageBox.Show(this, message, Brand + " · " + words[14], MessageBoxButtons.OK, MessageBoxIcon.Error);
        Close();
    }

    private static bool IsAppUrl(string value)
    {
        return string.Equals(value, StartUrl, StringComparison.Ordinal);
    }
}
