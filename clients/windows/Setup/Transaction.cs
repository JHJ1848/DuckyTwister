using System.Text;
using static DuckyTwister.Windows.Deployment;
using static DuckyTwister.Windows.Instance;

namespace DuckyTwister.Windows;

// A pending journal rolls back on the next invocation. A committed one only
// needs registration and cleanup. All payload moves stay on the target volume.
internal sealed class Transaction
{
    private readonly string root, pending, committed;
    private readonly Registration registration;
    private readonly string? fault;
    private string work = "";
    private Manifest oldFiles = new(), newFiles = new();

    internal Transaction(string root, Registration registration, bool test)
    {
        this.root = root;
        this.registration = registration;
        var state = test ? Path.Combine(Path.GetTempPath(), "DuckyTwister-setup") :
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "DuckyTwister", "Setup");
        pending = Path.Combine(state, ".pending-" + Id(root));
        committed = Path.Combine(state, ".done-" + Id(root));
        if (test) fault = Environment.GetEnvironmentVariable("DUCKYTWISTER_TEST_ABORT");
    }

    private IEnumerable<string> Names => oldFiles.Keys.Union(newFiles.Keys, Paths).OrderBy(n => n, Paths);
    private string Backup(int index) => Path.Combine(work, "old-" + index);
    private string Stage(int index) => Path.Combine(work, "new-" + index);

    // True means an earlier removal has just been finalized, possibly deleting root.
    internal bool Recover()
    {
        CheckPath(pending);
        CheckPath(committed);
        var finalize = File.Exists(committed);
        if (!finalize && !File.Exists(pending)) return false;
        var lines = File.ReadAllLines(finalize ? committed : pending);
        if (lines.Length < 3 || lines[0] != Id(root) || !Guid.TryParseExact(lines[1], "N", out _) ||
            !int.TryParse(lines[2], out int count) || count < 0 || count > lines.Length - 3)
            throw Invalid();
        work = Path.Combine(root, ".ducky-" + lines[1]);
        CheckPath(work);
        oldFiles = Manifest.Read(lines.Skip(3).Take(count));
        newFiles = Manifest.Read(lines.Skip(3 + count));
        if (finalize) Finish(recovering: true);
        else Rollback();
        return finalize && newFiles.Count == 0;
    }

    internal void Commit(Manifest previous, Manifest next, string source)
    {
        // Only after the receipt and registration have been validated. Exclude
        // absent resources from the journal too, so rollback restores absence.
        oldFiles = new Manifest();
        foreach (var pair in previous)
        {
            if (IsMissingResource(pair.Key)) continue;
            oldFiles.Add(pair.Key, pair.Value);
        }
        newFiles = next;
        long bytes = 1024 * 1024;
        foreach (var name in Names)
        {
            var path = Path.Combine(root, name);
            CheckPath(path);
            if (path.Length >= 256) throw new SetupError(30, "安装路径过长，请选择更短的目录。");
            if (oldFiles.TryGetValue(name, out var hash))
            {
                if (!File.Exists(path) || Hash(path) != hash) throw Invalid("原文件已缺失或改变，已停止以保护现有内容，请核对：" + name);
                // Older clients do not own InstanceGate. Windows can rename a
                // live PE image but cannot open it for writing or delete it.
                // Probe without writing before creating a journal or moving files.
                if (Paths.Equals(name, Exe) || name.EndsWith(".dll", StringComparison.OrdinalIgnoreCase))
                {
                    using var probe = File.Open(path, FileMode.Open, FileAccess.ReadWrite, FileShare.None);
                }
            }
            else if (File.Exists(path) || Directory.Exists(path))
                throw Invalid("新版本与已有文件重名，未覆盖：" + name);
            if (newFiles.ContainsKey(name)) bytes += new FileInfo(Path.Combine(source, name)).Length + 4096;
        }
        if (fault == "space" || new DriveInfo(root.Substring(0, 3)).AvailableFreeSpace < bytes)
            throw new SetupError(34, "磁盘可用空间不足，请释放空间后重试。");

        var token = Guid.NewGuid().ToString("N");
        work = Path.Combine(root, ".ducky-" + token);
        Directory.CreateDirectory(Path.GetDirectoryName(pending)!);
        var journal = new[] { Id(root), token, oldFiles.Count.ToString() }.Concat(oldFiles.Lines()).Concat(newFiles.Lines());
        var temporary = pending + ".tmp-" + token;
        using (var output = new FileStream(temporary, FileMode.CreateNew, FileAccess.Write, FileShare.None))
        {
            var data = Encoding.UTF8.GetBytes(string.Join("\n", journal));
            output.Write(data, 0, data.Length);
            output.Flush(true);
        }
        File.Move(temporary, pending);
        try
        {
            Directory.CreateDirectory(work);
            int index = 0;
            foreach (var name in Names)
            {
                if (newFiles.TryGetValue(name, out var hash))
                {
                    File.Copy(Path.Combine(source, name), Stage(index));
                    if (Hash(Stage(index)) != hash) throw Invalid();
                }
                index++;
            }
            index = 0;
            foreach (var name in Names)
            {
                var path = Path.Combine(root, name);
                CheckPath(path);
                if (oldFiles.ContainsKey(name))
                {
                    if (newFiles.ContainsKey(name)) File.Replace(Stage(index), path, Backup(index));
                    else File.Move(path, Backup(index));
                }
                else
                {
                    Directory.CreateDirectory(Path.GetDirectoryName(path)!);
                    File.Move(Stage(index), path);
                }
                index++;
                if (index == 6 && fault == "interrupt") Environment.Exit(35);
                if (index == 6 && fault == "io") throw new IOException("模拟写入失败。");
            }
            File.Move(pending, committed);
            if (fault == "committed") Environment.Exit(35);
        }
        catch
        {
            Rollback();
            throw;
        }
        // Test-mode only. Simulate a reader opening the backup between
        // committing the update and attempting to remove the old binaries.
        using var held = fault == "late-lock" && oldFiles.ContainsKey(Exe)
            ? File.OpenRead(Backup(Names.TakeWhile(name => !Paths.Equals(name, Exe)).Count())) : null;
        Finish(recovering: false);
    }

    private bool IsMissingResource(string name)
    {
        if (name != "WebView2-NOTICES.txt" &&
            (!name.StartsWith(@"site\", StringComparison.Ordinal) || Paths.Equals(name, @"site\build.json")))
            return false;
        var path = Path.Combine(root, name);
        CheckPath(path);
        // File.Exists also returns false for access failures and directories.
        try { File.GetAttributes(path); return false; }
        catch (FileNotFoundException) { return true; }
        catch (DirectoryNotFoundException) { return true; }
    }

    private void Rollback()
    {
        int index = 0;
        foreach (var name in Names)
        {
            var path = Path.Combine(root, name);
            var backup = Backup(index);
            CheckPath(path);
            CheckPath(backup);
            if (File.Exists(backup))
            {
                if (!oldFiles.TryGetValue(name, out var old) || Hash(backup) != old) throw Invalid();
                if (File.Exists(path))
                {
                    if (!newFiles.TryGetValue(name, out var updated) || Hash(path) != updated) throw Invalid();
                    File.Replace(backup, path, null);
                }
                else File.Move(backup, path);
            }
            else if (!oldFiles.ContainsKey(name) && File.Exists(path) && !File.Exists(Stage(index)))
            {
                if (Hash(path) != newFiles[name]) throw Invalid();
                File.Delete(path);
            }
            index++;
        }
        Cleanup(pending);
    }

    private void Finish(bool recovering)
    {
        foreach (var pair in newFiles)
        {
            var path = Path.Combine(root, pair.Key);
            CheckPath(path);
            if (Hash(path) != pair.Value) throw Invalid();
        }
        registration.Apply(newFiles);
        // Files and registration have been verified and committed. A mapped
        // image, virus scan or other late lock can still prevent deletion.
        // Keep the journal until all cleanup succeeds. A later invocation
        // must finish this transaction before it can start another one.
        try { Cleanup(committed); }
        catch (Exception e) when (e is UnauthorizedAccessException ||
            e is IOException && (e.HResult & 0xffff) is 32 or 33)
        {
            if (!recovering) return;
            throw new SetupError(32, "上次操作已完成，旧文件暂时无法清理。若多次重试仍失败，请检查安装目录的写入权限。");
        }
        if (newFiles.Count == 0) RemoveIfEmpty(root);
    }

    private void Cleanup(string journal)
    {
        int index = 0;
        var folders = new HashSet<string>(Paths);
        foreach (var name in Names)
        {
            foreach (var file in new[] { Stage(index), Backup(index) })
            {
                CheckPath(file);
                if (!File.Exists(file)) continue;
                // Never remove an unrelated file substituted for a backup
                // while waiting for the previous installation to be resumed.
                if (journal == committed && (!oldFiles.TryGetValue(name, out var original) ||
                    file != Backup(index) || Hash(file) != original))
                    throw Invalid("备份与原安装记录不符，已保留文件，请检查安装目录。");
                File.Delete(file);
            }
            for (var dir = Path.GetDirectoryName(name); !string.IsNullOrEmpty(dir); dir = Path.GetDirectoryName(dir))
                folders.Add(Path.Combine(root, dir));
            index++;
        }
        RemoveIfEmpty(work);
        foreach (var dir in folders.OrderByDescending(n => n.Length)) RemoveIfEmpty(dir);
        File.Delete(journal);
    }

    private static void RemoveIfEmpty(string path)
    {
        CheckPath(path);
        if (Directory.Exists(path) && !Directory.EnumerateFileSystemEntries(path).Any())
            Directory.Delete(path, recursive: false);
    }
}
