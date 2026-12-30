using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;

namespace DuckyTwister.Windows;

// Installation identity is bound to the path, never to a user-controlled profile path.
internal static class Instance
{
    internal const string Product = "com.duckytwister.chat.preview";
    internal const string Marker = ".duckytwister-preview-install";
    internal const string TestMarker = ".duckytwister-test-install";
    internal const string Receipt = ".duckytwister-files";

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    private static extern uint GetLongPathName(string path, StringBuilder result, int size);

    internal static string Canonical(string path)
    {
        var full = Path.GetFullPath(path);
        var longName = new StringBuilder(32768);
        var count = GetLongPathName(full, longName, longName.Capacity);
        return (count > 0 && count < longName.Capacity ? longName.ToString() : full).TrimEnd('\\');
    }

    internal static string Id(string path)
    {
        using var sha = SHA256.Create();
        var data = Encoding.UTF8.GetBytes(Canonical(path).ToUpperInvariant());
        return BitConverter.ToString(sha.ComputeHash(data), 0, 16).Replace("-", "");
    }

    private const string RunKey = @"Software\Microsoft\Windows\CurrentVersion\Run";
    private static string StartupName(string root) => "DuckyTwister." + Id(root);
    private static string StartupCommand(string root) => "\"" + Path.Combine(Canonical(root), "DuckyTwister.exe") + "\"";

    internal static bool StartsAutomatically(string root)
    {
        using var run = Microsoft.Win32.Registry.CurrentUser.OpenSubKey(RunKey);
        return StringComparer.OrdinalIgnoreCase.Equals(run?.GetValue(StartupName(root)) as string, StartupCommand(root));
    }

    internal static void SetAutoStart(string root, bool enabled)
    {
        if (!enabled && !StartsAutomatically(root)) return;
        using var run = Microsoft.Win32.Registry.CurrentUser.CreateSubKey(RunKey);
        string name = StartupName(root);
        if (enabled) run.SetValue(name, StartupCommand(root));
        else if (StringComparer.OrdinalIgnoreCase.Equals(run.GetValue(name) as string, StartupCommand(root)))
            run.DeleteValue(name, false);
    }

    internal static string DefaultPath(string local) => Path.Combine(local, "Programs", "DuckyTwisterPreview");

    internal static string Profile(string root, string local)
    {
        var marker = Path.Combine(root, Marker);
        var receipt = Path.Combine(root, Receipt);
        var installed = File.Exists(marker) && File.ReadAllText(marker) == Product &&
            File.Exists(receipt) && File.ReadLines(receipt).FirstOrDefault() == Id(root);
        var home = Path.Combine(local, "DuckyTwister");
        if (installed && StringComparer.OrdinalIgnoreCase.Equals(Canonical(root), Canonical(DefaultPath(local))))
            return Path.Combine(home, "WebView2");
        return Path.Combine(home, installed ? "Instances" : "Portable", Id(root), "WebView2");
    }
}
