using Microsoft.Win32;
using System.Windows.Forms;
using static DuckyTwister.Windows.Deployment;
using static DuckyTwister.Windows.Instance;

namespace DuckyTwister.Windows;

internal sealed class Registration
{
    private const string Apps = @"Software\DuckyTwister\Chat\Preview\";
    private const string Programs = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\";
    private readonly bool test, interactive;
    private readonly string root, key = "", label = "";
    internal bool IsDefault { get; }

    internal Registration(string root, bool test, bool interactive)
    {
        this.root = root;
        this.test = test;
        this.interactive = interactive;
        if (test) return;
        var local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        var data = Path.Combine(local, "DuckyTwister");
        if (Paths.Equals(root, data) || root.StartsWith(data + "\\", StringComparison.OrdinalIgnoreCase))
            throw Invalid("请勿将程序安装到用户资料目录内。");
        IsDefault = Paths.Equals(root, Canonical(DefaultPath(local)));
        var id = Id(root);
        key = IsDefault ? Product : Product + "." + id;
        label = ShortcutLabel(DesktopText.Brand());
    }

    private string ShortcutLabel(string brand)
    {
        var folder = Path.GetFileName(root);
        return IsDefault ? brand : brand + "（" + folder.Substring(0, Math.Min(folder.Length, 24))
            + " · " + Id(root).Substring(0, 8) + "）";
    }

    internal void Validate(bool existing, Manifest previous)
    {
        if (test) return;
        using var app = Registry.CurrentUser.OpenSubKey(Apps + key);
        using var entry = Registry.CurrentUser.OpenSubKey(Programs + key);
        if (!existing)
        {
            if (app != null || entry != null) throw Invalid();
            return;
        }
        if (app == null || entry == null || (string?)app.GetValue("InstallMarker") != Product ||
            !Paths.Equals(app.GetValue("InstallDir") as string, root) ||
            !Paths.Equals(entry.GetValue("InstallLocation") as string, root) ||
            !Paths.Equals(entry.GetValue("UninstallString") as string, "\"" + Path.Combine(root, Uninstall) + "\"") ||
            (previous.TryGetValue(Receipt, out var digest) ? (string?)app.GetValue("Receipt") != digest :
                app.GetValue("Receipt") != null || (string?)entry.GetValue("DisplayVersion") != "0.3.0"))
            throw Invalid("安装目录和当前用户的注册信息不一致，已停止操作。");
    }

    internal void Apply(Manifest files)
    {
        if (!test) ApplyRegistry(files);
        var install = files.Count != 0;
        var desktop = TryShortcut(true, install);
        var menu = TryShortcut(false, install);
        if (interactive && !test && (!desktop || !menu))
            MessageBox.Show(SetupMessages.Describe(install ? 35 : 36), DesktopText.Brand(), MessageBoxButtons.OK, MessageBoxIcon.Warning);
    }

    private void ApplyRegistry(Manifest files)
    {
        if (files.Count == 0)
        {
            SetAutoStart(root, false);
            DeleteOwnedKey(Apps + key, "InstallDir");
            DeleteOwnedKey(Programs + key, "InstallLocation");
            return;
        }
        using var app = Registry.CurrentUser.CreateSubKey(Apps + key);
        using var entry = Registry.CurrentUser.CreateSubKey(Programs + key);
        app.SetValue("InstallDir", root);
        app.SetValue("InstallMarker", Product);
        app.SetValue("Receipt", files[Receipt]);
        var command = "\"" + Path.Combine(root, Uninstall) + "\"";
        entry.SetValue("InstallLocation", root);
        entry.SetValue("DisplayName", label);
        entry.SetValue("DisplayIcon", "\"" + Path.Combine(root, Exe) + "\"");
        entry.SetValue("DisplayVersion", "0.6.0");
        entry.SetValue("Publisher", "DuckyTwister");
        entry.SetValue("UninstallString", command);
        entry.SetValue("QuietUninstallString", command + " /S");
        entry.SetValue("NoModify", 1);
        entry.SetValue("NoRepair", 1);
    }

    private bool TryShortcut(bool desktop, bool install)
    {
        if (test && Environment.GetEnvironmentVariable("DUCKYTWISTER_TEST_ABORT") != "shortcut") return true;
        try
        {
            var owner = Path.Combine(root, desktop ? ".owns-desktop-shortcut" : ".owns-start-menu-shortcut");
            CheckPath(owner);
            var ours = File.Exists(owner) && File.ReadAllText(owner) == "1";
            if (!ours && (!install || File.Exists(owner))) return true;
            try
            {
                if (test) throw new UnauthorizedAccessException("模拟快捷方式不可写。");
                Shortcut(desktop, install, owner, ours);
            }
            finally
            {
                // A stale ownership file alone would prevent reinstalling into
                // the otherwise empty directory after a Shell failure.
                if (!install && ours)
                {
                    CheckPath(owner);
                    if (File.ReadAllText(owner) == "1") File.Delete(owner);
                }
            }
            return true;
        }
        // Optional shell integration must not block recovery of a committed
        // installation. The other shortcut can still be updated independently.
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or System.Security.SecurityException
            or System.Runtime.InteropServices.COMException or Microsoft.CSharp.RuntimeBinder.RuntimeBinderException
            or SetupError or ArgumentException or NotSupportedException or InvalidCastException or TypeLoadException)
        {
            return false;
        }
    }

    private void DeleteOwnedKey(string name, string field)
    {
        using var entry = Registry.CurrentUser.OpenSubKey(name);
        if (entry == null) return;
        if (!Paths.Equals(entry.GetValue(field) as string, root)) throw Invalid();
        Registry.CurrentUser.DeleteSubKey(name);
    }

    private void Shortcut(bool desktop, bool install, string owner, bool ours)
    {
        var folder = Environment.GetFolderPath(desktop ? Environment.SpecialFolder.DesktopDirectory :
            Environment.SpecialFolder.Programs);
        if (string.IsNullOrEmpty(folder)) throw new DirectoryNotFoundException();
        var parent = folder;
        if (!desktop) folder = Path.Combine(parent, DesktopText.Brand());
        var link = Path.Combine(folder, label + ".lnk");
        var target = Path.Combine(root, Exe);
        if (ours)
        {
            // A previous installer may have used another UI language or the old preview label.
            foreach (var brand in new[] { "Ducky Twister（内测）", "Ducky Twister", "太鸟转转转", "太鳥轉轉轉" })
            {
                var oldFolder = desktop ? parent : Path.Combine(parent, brand);
                var oldLabel = !IsDefault && brand == "Ducky Twister（内测）" ? ShortcutLabel("Ducky Twister") : ShortcutLabel(brand);
                var oldLink = Path.Combine(oldFolder, oldLabel + ".lnk");
                if (Paths.Equals(oldLink, link) || !File.Exists(oldLink)) continue;
                CheckPath(oldLink);
                dynamic previousShell = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell", true));
                dynamic previous = previousShell.CreateShortcut(oldLink);
                if (Paths.Equals((string)previous.TargetPath, target) && string.IsNullOrEmpty((string)previous.Arguments))
                    File.Delete(oldLink);
                if (!desktop && Directory.Exists(oldFolder) && !Directory.EnumerateFileSystemEntries(oldFolder).Any())
                    Directory.Delete(oldFolder, false);
            }
        }
        if (install)
        {
            if (File.Exists(link)) return;
            Directory.CreateDirectory(folder);
            dynamic shell = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell", true));
            dynamic shortcut = shell.CreateShortcut(link);
            shortcut.TargetPath = target;
            shortcut.WorkingDirectory = root;
            shortcut.Description = root;
            shortcut.Save();
            if (!ours) File.WriteAllText(owner, "1");
        }
        else if (ours)
        {
            if (File.Exists(link) && (File.GetAttributes(link) & FileAttributes.ReparsePoint) == 0)
            {
                dynamic shell = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell", true));
                dynamic shortcut = shell.CreateShortcut(link);
                if (Paths.Equals((string)shortcut.TargetPath, target) && string.IsNullOrEmpty((string)shortcut.Arguments))
                    File.Delete(link);
            }
            if (!desktop && Directory.Exists(folder) && !Directory.EnumerateFileSystemEntries(folder).Any())
                Directory.Delete(folder, recursive: false);
        }
    }
}
