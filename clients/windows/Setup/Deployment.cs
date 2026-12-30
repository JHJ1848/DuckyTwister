using System.Security.Cryptography;
using System.Text;
using System.Windows.Forms;
using static DuckyTwister.Windows.Instance;

namespace DuckyTwister.Windows;

internal sealed class SetupError : Exception
{
    internal int Code { get; }
    internal SetupError(int code, string message) : base(message) => Code = code;
}

internal static class Deployment
{
    internal const string Exe = "DuckyTwister.exe", Uninstall = "Uninstall.exe";
    internal static readonly StringComparer Paths = StringComparer.OrdinalIgnoreCase;
    private static readonly string Source = Path.Combine(AppContext.BaseDirectory, "payload");

    [STAThread]
    private static int Main(string[] args)
    {
        // In-app refresh hides the wizard, but failures must still reach the user after the app exits.
        bool interactive = args.Length == 2 && (args[1] == "interactive" || args[0] == "refresh");
        while (true)
        {
            try
            {
                // NSIS writes the selected folder as data, never as part of a command line.
                var input = File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "target.txt"), Encoding.Unicode);
                if (args.Length != 2 || !new[] { "install", "refresh", "fresh-test", "upgrade-test", "remove", "remove-test", "inplace-test" }.Contains(args[0]))
                    throw new SetupError(30, "安装参数不完整。");
                Apply(input, args[0], interactive);
                return 0;
            }
            catch (Exception ex)
            {
                var code = ex is SetupError issue ? issue.Code :
                    ex is IOException && (ex.HResult & 0xffff) is 32 or 33 ? 32 : 30;
                if (!interactive) return code;
                if (code == 32)
                {
                    var choice = MessageBox.Show(SetupMessages.Describe(32),
                        DesktopText.Brand(), MessageBoxButtons.RetryCancel, MessageBoxIcon.Information);
                    if (choice == DialogResult.Retry) continue;
                }
                else
                {
                    MessageBox.Show(SetupMessages.Describe(code, ex is SetupError ? ex.Message : null),
                        DesktopText.Brand() + " · " + code, MessageBoxButtons.OK, MessageBoxIcon.Warning);
                }
                return code;
            }
        }
    }

    private static InstanceGate AcquireTarget(string root, bool ask, bool waitForExit)
    {
        var gate = new InstanceGate(root, activate: false);
        if (gate.IsOwner) return gate;
        using (gate)
        {
            if (!waitForExit && (!ask || !gate.RequestGracefulExit(() =>
                MessageBox.Show(DesktopText.Words(DesktopText.Language(null))[13] + "\n\n" + root,
                    DesktopText.Brand(), MessageBoxButtons.YesNo, MessageBoxIcon.Question,
                    MessageBoxDefaultButton.Button2) == DialogResult.Yes)))
                throw new SetupError(32, "程序正在运行，请从该实例的托盘菜单选择「退出应用」。");
        }
        // Never terminate a process. Re-acquire only this directory's gate after WebView2 closes.
        for (var attempt = 0; attempt < 100; attempt++)
        {
            Thread.Sleep(100);
            gate = new InstanceGate(root, activate: false);
            if (gate.IsOwner) return gate;
            gate.Dispose();
        }
        throw new SetupError(32, "程序尚未完全退出。");
    }

    private static void Apply(string input, string mode, bool interactive)
    {
        bool test = mode.EndsWith("-test", StringComparison.Ordinal);
        bool remove = mode.StartsWith("remove", StringComparison.Ordinal) || mode == "inplace-test";
        if (input.Length < 4 || !char.IsLetter(input[0]) || input[1] != ':' || input[2] != '\\' ||
            input.Substring(3).TrimEnd('\\').Split('\\').Any(p => !ValidName(p)))
            throw new SetupError(30, "请使用完整的本地目录，不能选择盘符根目录、相对路径或无效文件名。");
        var root = Canonical(input);
        if (root.Length > 160 || new DriveInfo(root.Substring(0, 3)).DriveType is not (DriveType.Fixed or DriveType.Removable))
            throw new SetupError(30, "请选择路径不超过 160 个字符的本地磁盘目录。");
        CheckPath(root);
        foreach (var parent in Ancestors(root))
            if (File.Exists(Path.Combine(parent, Marker)))
                throw Invalid("请不要安装在另一个实例的子目录中。");
        if (remove || mode == "upgrade-test" || mode == "refresh")
        {
            if (!Directory.Exists(root)) throw Invalid();
        }
        else Directory.CreateDirectory(root);
        root = Canonical(root);
        CheckPath(root);
        using var gate = AcquireTarget(root, interactive && !test && File.Exists(Path.Combine(root, Marker)), mode == "refresh");
        var registration = new Registration(root, test, interactive);
        var transaction = new Transaction(root, registration, test);
        if (transaction.Recover())
        {
            if (remove) return;
            if (mode == "upgrade-test" || mode == "refresh") throw Invalid();
            Directory.CreateDirectory(root);
            CheckPath(root);
        }
        bool existing = File.Exists(Path.Combine(root, Marker));
        if (!existing && (remove || mode == "upgrade-test" || mode == "refresh") || existing && mode == "fresh-test")
            throw Invalid();
        if (!existing && Directory.EnumerateFileSystemEntries(root).Any())
            throw Invalid("此目录已有其他文件，请选择空目录或已安装的 Ducky Twister 目录。");

        var identity = (test ? "test-" : "") + Id(root);
        var previous = new Manifest();
        if (existing)
        {
            RequireMarker(root, Marker, Product);
            var isTest = File.Exists(Path.Combine(root, TestMarker));
            if (test != isTest) throw Invalid();
            if (test) RequireMarker(root, TestMarker, "1");
            var receipt = Path.Combine(root, Receipt);
            CheckPath(receipt);
            if (File.Exists(receipt))
            {
                var lines = File.ReadAllLines(receipt);
                if (lines.Length < 2 || lines[0] != identity) throw Invalid();
                previous = Manifest.Read(lines.Skip(1));
                if (!previous.ContainsKey(Exe) || !previous.ContainsKey(Uninstall) || !previous.ContainsKey(@"site\index.html"))
                    throw Invalid();
                previous.Add(Receipt, Hash(receipt));
            }
            else
            {
                if (remove || !test && !registration.IsDefault) throw Invalid();
                using var stream = typeof(Deployment).Assembly.GetManifestResourceStream("legacy");
                using var reader = new StreamReader(stream);
                previous = Manifest.Read(reader.ReadToEnd().Split(new[] { '\r', '\n' }, StringSplitOptions.RemoveEmptyEntries));
            }
            previous.Add(Marker, Hash(Path.Combine(root, Marker)));
            if (test) previous.Add(TestMarker, Hash(Path.Combine(root, TestMarker)));
        }
        registration.Validate(existing, previous);
        if (mode == "inplace-test") previous.Remove(Uninstall);
        var next = new Manifest();
        if (!remove)
        {
            // A Retry uses the same extracted payload. The previous pass
            // may already have generated these instance-specific files.
            foreach (var path in Directory.GetFiles(Source, "*", SearchOption.AllDirectories))
            {
                var name = path.Substring(Source.Length + 1);
                if (name is Receipt or Marker or TestMarker) continue;
                next.Add(name, Hash(path));
            }
            next = Manifest.Read(next.Lines());
            if (!next.ContainsKey(Exe) || !next.ContainsKey(Uninstall) || !next.ContainsKey(@"site\index.html"))
                throw Invalid("安装包不完整。");
            File.WriteAllLines(Path.Combine(Source, Receipt), new[] { identity }.Concat(next.Lines()));
            File.WriteAllText(Path.Combine(Source, Marker), Product);
            if (test) File.WriteAllText(Path.Combine(Source, TestMarker), "1");
            foreach (var name in new[] { Receipt, Marker, TestMarker })
                if (name != TestMarker || test) next.Add(name, Hash(Path.Combine(Source, name)));
        }
        if (mode == "refresh") WaitForImages(root, previous);
        transaction.Commit(previous, next, Source);
    }

    // The last managed gate can close before Windows unmaps the executable and WebView libraries.
    // Wait only for verified installation paths, before creating the migration journal.
    private static void WaitForImages(string root, Manifest previous)
    {
        var timer = System.Diagnostics.Stopwatch.StartNew();
        foreach (var name in previous.Keys)
        {
            if (!Paths.Equals(name, Exe) && !name.EndsWith(".dll", StringComparison.OrdinalIgnoreCase)) continue;
            var path = Path.Combine(root, name);
            while (true)
            {
                CheckPath(path);
                try
                {
                    using var probe = File.Open(path, FileMode.Open, FileAccess.ReadWrite, FileShare.None);
                    break;
                }
                catch (Exception error) when (error is UnauthorizedAccessException ||
                    error is IOException && (error.HResult & 0xffff) is 32 or 33)
                {
                    if (timer.ElapsedMilliseconds >= 8000) throw new SetupError(32, "文件仍在使用。");
                    Thread.Sleep(120);
                }
            }
        }
    }

    internal static SetupError Invalid(string message = "安装信息、目录或文件校验不匹配，已停止以保护现有文件。") => new(31, message);

    internal static string Hash(string path)
    {
        using var stream = File.OpenRead(path);
        using var sha = SHA256.Create();
        return BitConverter.ToString(sha.ComputeHash(stream)).Replace("-", "");
    }

    private static void RequireMarker(string root, string name, string value)
    {
        var path = Path.Combine(root, name);
        CheckPath(path);
        if (!File.Exists(path) || File.ReadAllText(path) != value) throw Invalid();
    }

    internal static bool ValidName(string p) => p.Length > 0 && p.TrimEnd(' ', '.') == p &&
        p.IndexOfAny(Path.GetInvalidFileNameChars()) < 0 &&
        !System.Text.RegularExpressions.Regex.IsMatch(p, @"^(CON|PRN|AUX|NUL|COM\d|LPT\d)(\.|$)",
            System.Text.RegularExpressions.RegexOptions.IgnoreCase);

    private static IEnumerable<string> Ancestors(string path)
    {
        for (var parent = Directory.GetParent(path); parent != null; parent = parent.Parent)
            yield return parent.FullName;
    }

    internal static void CheckPath(string path)
    {
        foreach (var part in Ancestors(path).Reverse().Append(path))
        {
            try
            {
                if ((File.GetAttributes(part) & FileAttributes.ReparsePoint) != 0)
                    throw new SetupError(33, "目录或文件包含链接、联接点或其他重定向，请选择普通目录。");
            }
            catch (FileNotFoundException) { }
            catch (DirectoryNotFoundException) { }
        }
    }
}

internal sealed class Manifest : Dictionary<string, string>
{
    internal Manifest() : base(Deployment.Paths) { }
    internal IEnumerable<string> Lines() => this.Select(pair => pair.Value + " " + pair.Key);
    internal static Manifest Read(IEnumerable<string> lines)
    {
        var files = new Manifest();
        foreach (var line in lines)
        {
            if (line.Length <= 65 || line[64] != ' ' || !line.Take(64).All(Uri.IsHexDigit)) throw Deployment.Invalid();
            var name = line.Substring(65);
            if (!name.Split('\\').All(Deployment.ValidName) ||
                !(name is Deployment.Exe or Deployment.Uninstall or Marker or TestMarker or Receipt or
                    "DuckyTwister.exe.config" or "Microsoft.Web.WebView2.Core.dll" or "Microsoft.Web.WebView2.WinForms.dll" or
                    "WebView2Loader.dll" or "WebView2-NOTICES.txt" or @"site\build.json" or @"site\update-public.json" ||
                    name.StartsWith(@"site\", StringComparison.Ordinal) &&
                    new[] { ".js", ".css", ".html", ".webmanifest", ".webp", ".svg", ".png", ".txt", ".woff2", ".jpg", ".avif", ".gif", ".mp3", ".wav", ".ico" }
                        .Contains(Path.GetExtension(name), Deployment.Paths)))
                throw Deployment.Invalid();
            files.Add(name, line.Substring(0, 64));
        }
        return files;
    }
}
