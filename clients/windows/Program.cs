using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace DuckyTwister.Windows;

internal static class Program
{
    [STAThread]
    private static void Main()
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        Application.Run(new DuckyTwisterForm());
    }
}

internal sealed class DuckyTwisterForm : Form
{
    private const string Host = "app.duckytwister.local";
    private const string StartUrl = "https://app.duckytwister.local/index.html?native=windows";
    private readonly WebView2 view = new() { Dock = DockStyle.Fill, AllowExternalDrop = true };

    public DuckyTwisterForm()
    {
        Text = "Ducky Twister（太鸟转转转聊天室）";
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath) ?? SystemIcons.Application;
        StartPosition = FormStartPosition.CenterScreen;
        ClientSize = new Size(1240, 820);
        MinimumSize = new Size(820, 600);
        AutoScaleMode = AutoScaleMode.Dpi;
        BackColor = Color.FromArgb(23, 25, 29);
        view.DefaultBackgroundColor = BackColor;
        Controls.Add(view);
        Shown += async (_, _) => await InitializeWebViewAsync();
    }

    private async Task InitializeWebViewAsync()
    {
        try
        {
            var profile = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "DuckyTwister", "WebView2");
            await LoadSiteAsync(profile);
        }
        catch (WebView2RuntimeNotFoundException)
        {
            ShowStartupError(
                "此电脑尚未安装 Microsoft Edge WebView2 Runtime。\n\n请安装 Evergreen Bootstrapper 或 Evergreen Standalone Installer 后重新启动Ducky Twister。\n\n下载地址：\nhttps://developer.microsoft.com/microsoft-edge/webview2/");
        }
        catch (Exception ex)
        {
            ShowStartupError("Ducky Twister无法启动网页界面。\n\n" + ex.Message);
        }
    }

    internal async Task LoadSiteAsync(string profile)
    {
        var siteRoot = Path.Combine(AppContext.BaseDirectory, "site");
        if (!File.Exists(Path.Combine(siteRoot, "index.html")))
            throw new FileNotFoundException("安装包中缺少网页文件 index.html。");
        Directory.CreateDirectory(profile);
        CoreWebView2Environment.GetAvailableBrowserVersionString();
        var environment = await CoreWebView2Environment.CreateAsync(userDataFolder: profile);
        if (IsDisposed) return;
        await view.EnsureCoreWebView2Async(environment);
        if (IsDisposed) return;
        var core = view.CoreWebView2;
        core.SetVirtualHostNameToFolderMapping(Host, siteRoot, CoreWebView2HostResourceAccessKind.DenyCors);
        core.Settings.AreDefaultContextMenusEnabled = true;
        core.Settings.AreDevToolsEnabled = false;
        core.Settings.IsStatusBarEnabled = false;
        core.Settings.IsZoomControlEnabled = true;
        core.NavigationStarting += (_, e) => e.Cancel = !IsAppUrl(e.Uri);
        core.NewWindowRequested += (_, e) => e.Handled = true;
        core.ProcessFailed += (_, _) => Text = "Ducky Twister — 网页进程异常，请重新启动";
        view.Source = new Uri(StartUrl);
    }

    private void ShowStartupError(string message)
    {
        view.Visible = false;
        MessageBox.Show(this, message, "Ducky Twister启动失败", MessageBoxButtons.OK, MessageBoxIcon.Error);
        Close();
    }

    private static bool IsAppUrl(string value)
    {
        if (!Uri.TryCreate(value, UriKind.Absolute, out var uri)) return false;
        return uri.Scheme == Uri.UriSchemeHttps && uri.IsDefaultPort &&
               uri.Host.Equals(Host, StringComparison.OrdinalIgnoreCase);
    }
}
