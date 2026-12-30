using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;
using Microsoft.Win32.SafeHandles;

namespace DuckyTwister.Windows;

// One writer per installation. The account pointer and all receipts stay at home, never
// on user-selected media. The previous tree remains intact until explicit cleanup.
internal sealed class LocalVault
{
    private const string Marker = ".ducky-vault-v1", InstanceFile = ".ducky-store-v1";
    private static readonly string[] Categories = { "chats", "images", "voice", "files" };
    private static readonly StringComparer Paths = StringComparer.OrdinalIgnoreCase;
    private readonly JavaScriptSerializer json = new() { MaxJsonLength = int.MaxValue, RecursionLimit = 12 };
    private readonly string home, metadata, pointer, owner, instance, metadataId;
    private Ledger state = new();
    private readonly string account;
    private Migration? proposed;

    internal sealed class Migration
    {
        public string token { get; set; } = NewId();
        public string source { get; set; } = "";
        public string target { get; set; } = "";
        public long bytes { get; set; }
        public ulong free { get; set; }
        internal string? Parent;
        internal string ParentIdentity = "";
    }

    private sealed class Copy
    {
        public string Path { get; set; } = "";
        public string Id { get; set; } = "";
        public string Identity { get; set; } = "";
        public string[] CategoriesId { get; set; } = Array.Empty<string>();
        public string Receipt { get; set; } = "";
    }

    private sealed class Ledger
    {
        public string Owner { get; set; } = "";
        public Copy Active { get; set; } = new();
        public List<Copy> Old { get; set; } = new();
        public Copy? Pending { get; set; }
    }

    private sealed class Item
    {
        public string Name { get; set; } = "";
        public bool Directory { get; set; }
        public string Identity { get; set; } = "";
        public long Length { get; set; }
        public long Modified { get; set; }
        public string Hash { get; set; } = "";
    }

    internal string Root => state.Active.Path;
    internal string DefaultRoot { get; }
    internal string[] Previous => state.Old.Select(c => c.Path).ToArray();

    private static void Check(bool condition)
    {
        if (!condition) throw new IOException("存储目录不安全、已被修改或不属于当前账号，已停止操作。");
    }

    private static void Verify(bool condition)
    {
        if (!condition) throw new IOException("本地存储完整性校验失败，已停止操作。");
    }

    private static string NewId() => Guid.NewGuid().ToString("N");
    private static string Hex(byte[] data) => BitConverter.ToString(data).Replace("-", "");
    private static string Hash(string value)
    {
        using var sha = SHA256.Create();
        return Hex(sha.ComputeHash(Encoding.UTF8.GetBytes(value)));
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CreateDirectory(string path, IntPtr attributes);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern SafeFileHandle CreateFile(string path, uint access, uint sharing, IntPtr security,
        uint creation, uint flags, IntPtr template);

    [StructLayout(LayoutKind.Sequential)]
    private struct FileInfoNative
    {
        public uint Attributes, CreatedLow, CreatedHigh, AccessLow, AccessHigh, WriteLow, WriteHigh,
            Serial, SizeHigh, SizeLow, Links, IndexHigh, IndexLow;
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetFileInformationByHandle(SafeFileHandle handle, out FileInfoNative info);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool SetFileInformationByHandle(SafeFileHandle handle, int type, ref int value, int size);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern uint GetLongPathName(string path, StringBuilder result, int size);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool GetDiskFreeSpaceEx(string path, out ulong available, out ulong capacity, out ulong free);

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct StreamRecord
    {
        public long Length;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 296)] public string Name;
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr FindFirstStreamW(string path, int level, out StreamRecord data, uint flags);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool FindNextStreamW(IntPtr search, out StreamRecord data);

    [DllImport("kernel32.dll")]
    private static extern bool FindClose(IntPtr search);

    private static void NoExtraStreams(string path)
    {
        var search = FindFirstStreamW(@"\\?\" + path, 0, out var stream, 0);
        if (search == new IntPtr(-1))
        {
            // Filesystems without named streams return ERROR_INVALID_PARAMETER.
            Check(Marshal.GetLastWin32Error() is 38 or 87);
            return;
        }
        try
        {
            Check(stream.Name == "::$DATA" && !FindNextStreamW(search, out _) && Marshal.GetLastWin32Error() == 38);
        }
        finally { FindClose(search); }
    }

    private static string Full(string path)
    {
        Check(Regex.IsMatch(path, @"\A[A-Za-z]:\\") && path.IndexOf(':', 2) < 0 && !path.Contains('/'));
        foreach (string part in path.Substring(3).TrimEnd('\\').Split('\\'))
            Check(part.Length > 0 && !part.EndsWith(".") && !part.EndsWith(" "));
        var full = Path.GetFullPath(path).TrimEnd('\\');
        Check(new DriveInfo(full.Substring(0, 3)).DriveType is DriveType.Fixed or DriveType.Removable);
        return full;
    }

    private static bool Inside(string path, string root) =>
        Paths.Equals(path, root) || path.StartsWith(root + "\\", StringComparison.OrdinalIgnoreCase);

    // Walk from the drive down, including a dangling junction itself. Do not infer
    // nonexistence from Directory.Exists, which also masks access errors.
    private static bool Exists(string path)
    {
        try
        {
            Check((File.GetAttributes(path) & FileAttributes.ReparsePoint) == 0);
            return true;
        }
        catch (FileNotFoundException) { return false; }
        catch (DirectoryNotFoundException) { return false; }
    }

    private static string Folder(string path, bool create = false)
    {
        var full = Full(path);
        string current = full.Substring(0, 3);
        foreach (string part in full.Substring(3).Split('\\'))
        {
            current = Path.Combine(current, part);
            if (!Exists(current))
            {
                Check(create);
                NewFolder(current);
            }
            Check(Directory.Exists(current));
        }
        var name = new StringBuilder(32768);
        uint length = GetLongPathName(full, name, name.Capacity);
        Check(length > 0 && length < name.Capacity);
        return name.ToString();
    }

    private static void NewFolder(string path)
    {
        if (!CreateDirectory(path, IntPtr.Zero)) throw new IOException("无法创建独立存储目录。", new Win32Exception());
        Check(Exists(path));
    }

    private static SafeFileHandle Open(string path, bool directory, bool deleting = false)
    {
        // OPEN_REPARSE_POINT + BACKUP_SEMANTICS. When deleting, deny writes and
        // renames through the entire final identity/hash check and disposition.
        var handle = CreateFile(@"\\?\" + path, (directory ? 0x80u : 0x80000000u) | (deleting ? 0x10000u : 0u),
            deleting ? 1u : 7u, IntPtr.Zero, 3, 0x02200000, IntPtr.Zero);
        if (handle.IsInvalid) throw new IOException("无法锁定本地存储文件。", new Win32Exception());
        return handle;
    }

    private static string Identity(SafeFileHandle handle, bool directory)
    {
        if (!GetFileInformationByHandle(handle, out var info)) throw new IOException("文件标识不可用。", new Win32Exception());
        Check((info.Attributes & 0x410) == (directory ? 0x10 : 0) && (directory || info.Links == 1));
        return $"{info.Serial:X8}{info.IndexHigh:X8}{info.IndexLow:X8}{info.CreatedHigh:X8}{info.CreatedLow:X8}";
    }

    private static string Identity(string path, bool directory)
    {
        using var handle = Open(path, directory);
        return Identity(handle, directory);
    }

    private static void Atomic(string path, string text)
    {
        var temp = Path.Combine(Path.GetDirectoryName(path)!, "." + NewId() + ".tmp");
        byte[] bytes = Encoding.UTF8.GetBytes(text);
        using (var output = new FileStream(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None))
        {
            output.Write(bytes, 0, bytes.Length);
            output.Flush(true);
        }
        if (Exists(path))
        {
            Identity(path, false);
            File.Replace(temp, path, null);
        }
        else File.Move(temp, path);
    }

    private static string Read(string path)
    {
        Check(Exists(path));
        Identity(path, false);
        return File.ReadAllText(path, Encoding.UTF8);
    }

    private string Mark(Copy copy) => owner + ":" + copy.Id + ":" + copy.Identity;
    private string Receipt(Copy copy) => Path.Combine(metadata, copy.Id + ".list");
    private string Archive(Copy copy) => Path.Combine(metadata, "saved-" + copy.Id);

    private void AssertOwned(Copy copy)
    {
        Check(Guid.TryParseExact(copy.Id, "N", out _) && Paths.Equals(Folder(copy.Path), copy.Path));
        Check(Paths.Equals(copy.Path, DefaultRoot) || Paths.Equals(copy.Path, Archive(copy)) ||
            (!Inside(copy.Path, home) && !Inside(home, copy.Path) && Path.GetFileName(copy.Path) == "DuckyTwister-" + copy.Id));
        Check(Identity(copy.Path, true) == copy.Identity && Read(Path.Combine(copy.Path, Marker)) == Mark(copy));
        Check(copy.CategoriesId.SequenceEqual(CategoryIdentities(copy)));
    }

    private static string[] CategoryIdentities(Copy copy) =>
        Categories.Select(name => Identity(Folder(Path.Combine(copy.Path, name)), true)).ToArray();

    private void Initialize(Copy copy)
    {
        NewFolder(copy.Path);
        copy.Identity = Identity(copy.Path, true);
        Atomic(Path.Combine(copy.Path, Marker), Mark(copy));
        foreach (string category in Categories) NewFolder(Path.Combine(copy.Path, category));
        copy.CategoriesId = CategoryIdentities(copy);
    }

    private void Save(Ledger next)
    {
        CheckHome();
        var body = json.Serialize(next);
        Atomic(pointer, Hash(body) + "\n" + body);
        state = next;
    }

    private Ledger Load()
    {
        string raw = Read(pointer);
        Verify(raw.Length > 65 && raw[64] == '\n' && Hash(raw.Substring(65)) == raw.Substring(0, 64));
        var data = json.Deserialize<Ledger>(raw.Substring(65));
        Check(data.Owner == owner);
        return data;
    }

    internal LocalVault(string home, string account) : this(home, account, null) { }

    // Relocation accepts only the original directory, never a copy of its marker.
    internal LocalVault(string home, string account, string? relocated)
    {
        this.account = account;
        if (account == null || !Regex.IsMatch(account, @"\A[a-f0-9]{64}\z")) throw new ArgumentException(nameof(account));
        this.home = Folder(home, true);
        var store = Path.Combine(this.home, "Vaults");
        var stamp = Path.Combine(store, InstanceFile);
        if (!Exists(store)) NewFolder(store);
        Folder(store);
        if (!Exists(stamp))
        {
            Check(!Directory.EnumerateFileSystemEntries(store).Any());
            Atomic(stamp, NewId());
        }
        instance = Read(stamp);
        Check(Guid.TryParseExact(instance, "N", out _));
        owner = "DuckyTwister.v1:" + instance + ":" + Hash(this.home.ToUpperInvariant()) + ":" + account;
        // Shorten only the directory component, never the account in the ownership proof.
        metadata = Folder(Path.Combine(store, Hash(account).Substring(0, 32).ToLowerInvariant()), true);
        metadataId = Identity(metadata, true);
        DefaultRoot = Path.Combine(metadata, "default");
        pointer = Path.Combine(metadata, "current");
        if (relocated != null) Check(Exists(pointer));
        if (!Exists(pointer))
        {
            Check(!Directory.EnumerateFileSystemEntries(metadata).Any());
            var first = new Copy { Path = DefaultRoot, Id = NewId() };
            Initialize(first);
            Save(new Ledger { Owner = owner, Active = first });
        }
        if (relocated != null)
        {
            state = Load();
            Check(!Paths.Equals(state.Active.Path, DefaultRoot));
            var previousParent = Path.GetDirectoryName(Root);
            state.Active.Path = Folder(relocated);
            AssertOwned(state.Active);
            Check(!Paths.Equals(Root, DefaultRoot) && !Paths.Equals(Root, Archive(state.Active)));
            CheckRecords(Root, Inventory(Root), CancellationToken.None);
            // Drive-letter changes can also move sibling backups. Update only
            // those whose marker, physical identity and category IDs still match.
            foreach (var old in state.Old.Where(c => Paths.Equals(Path.GetDirectoryName(c.Path), previousParent)))
            {
                string original = old.Path;
                old.Path = Path.Combine(Path.GetDirectoryName(Root)!, Path.GetFileName(original));
                try { AssertOwned(old); }
                catch (Exception ex) when (ex is IOException or UnauthorizedAccessException) { old.Path = original; }
            }
            Save(state);
        }
        Recover();
    }

    private void CheckHome()
    {
        Check(Paths.Equals(Folder(metadata), metadata) && Identity(metadata, true) == metadataId &&
            Read(Path.Combine(home, "Vaults", InstanceFile)) == instance);
    }

    internal void AssertActive()
    {
        CheckHome();
        var active = Load().Active;
        Check(active.Id == state.Active.Id && Paths.Equals(active.Path, Root) && active.Identity == state.Active.Identity);
        AssertOwned(active);
    }

    private void Recover()
    {
        CheckHome();
        state = Load();
        AssertOwned(state.Active);
        // Only inactive defaults can be renamed. Recover a power loss between
        // the directory rename and the replacement of the pointer.
        var oldDefault = state.Old.SingleOrDefault(c => Paths.Equals(c.Path, DefaultRoot));
        if (oldDefault != null && !Exists(DefaultRoot) && Exists(Archive(oldDefault)))
        {
            oldDefault.Path = Archive(oldDefault);
            AssertOwned(oldDefault);
            Save(state);
        }
        if (state.Pending != null)
        {
            var pending = state.Pending;
            // After a mid-copy crash, only adopt an intact subset of files that
            // exactly match the source. Never erase unverifiable partial data.
            if (pending.Receipt.Length == 0)
            {
                try
                {
                    AssertOwned(pending);
                    var subset = Inventory(pending.Path);
                    var known = Inventory(Root).ToDictionary(i => i.Name, Paths);
                    foreach (var item in subset)
                    {
                        Check(known.TryGetValue(item.Name, out var itemInSource) && itemInSource.Directory == item.Directory);
                        if (item.Directory) continue;
                        item.Hash = Transfer(Path.Combine(pending.Path, item.Name), null, null);
                        if (item.Name != Marker)
                            Verify(item.Hash == Transfer(Path.Combine(Root, item.Name), null, null));
                    }
                    StoreReceipt(pending, subset);
                }
                catch (Exception ex) when (ex is IOException or UnauthorizedAccessException) { }
            }
            if (pending.Receipt.Length > 0)
            {
                if (Paths.Equals(pending.Path, Archive(pending)) && !Exists(pending.Path) && Exists(DefaultRoot)
                    && Identity(DefaultRoot, true) == pending.Identity) pending.Path = DefaultRoot;
                state.Old.Add(pending);
            }
            state.Pending = null;
            Save(state);
        }
    }

    private string Parent(string raw)
    {
        var parent = Folder(raw);
        Check(!Inside(parent, home) && !Inside(home, parent));
        Check(!Inside(parent, Root) && !Inside(Root, parent));
        foreach (var copy in state.Old)
            Check(!Inside(parent, copy.Path) && (!Inside(copy.Path, parent) || Paths.Equals(Path.GetDirectoryName(copy.Path), parent)));
        for (DirectoryInfo? dir = new(parent); dir != null; dir = dir.Parent)
        {
            Check(!Exists(Path.Combine(dir.FullName, Marker)) && !Exists(Path.Combine(dir.FullName, InstanceFile)));
            Check(!Exists(Path.Combine(dir.FullName, ".duckytwister-preview-install")));
        }
        return parent;
    }

    private static List<Item> Inventory(string root)
    {
        var items = new List<Item>();
        void Visit(string path)
        {
            foreach (string child in Directory.EnumerateFileSystemEntries(path))
            {
                Check(Exists(child));
                string relative = child.Substring(root.Length + 1);
                bool directory = Directory.Exists(child);
                if (Paths.Equals(path, root))
                    Check((directory && Categories.Contains(relative)) || (!directory && relative == Marker));
                string name = Path.GetFileName(child);
                Check(!name.EndsWith(" ") && !name.EndsWith(".") && !name.Contains(':'));
                var item = new Item { Name = relative, Directory = directory, Identity = Identity(child, directory) };
                items.Add(item);
                if (directory) Visit(child);
                else
                {
                    var file = new FileInfo(child);
                    item.Length = file.Length;
                    item.Modified = file.LastWriteTimeUtc.Ticks;
                }
            }
        }
        Visit(root);
        Check(items.Select(i => i.Name).Distinct(Paths).Count() == items.Count &&
            Categories.All(c => items.Any(i => i.Name == c && i.Directory)));
        return items.OrderBy(i => i.Name, StringComparer.Ordinal).ToList();
    }

    private static bool Same(List<Item> expected, List<Item> actual, bool identity)
    {
        return expected.Count == actual.Count && expected.Zip(actual, (a, b) =>
            a.Name == b.Name && a.Directory == b.Directory && (a.Name == Marker || a.Length == b.Length) &&
            (!identity || (a.Identity == b.Identity && a.Modified == b.Modified && a.Length == b.Length))).All(match => match);
    }

    private static string Transfer(string file, string? destination, Action<int>? advance)
    {
        using var source = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.Read);
        Identity(source.SafeFileHandle, false);
        using var output = destination == null ? null :
            new FileStream(destination, FileMode.CreateNew, FileAccess.Write, FileShare.None);
        using var sha = SHA256.Create();
        var buffer = new byte[128 * 1024];
        int size;
        while ((size = source.Read(buffer, 0, buffer.Length)) != 0)
        {
            sha.TransformBlock(buffer, 0, size, null, 0);
            output?.Write(buffer, 0, size);
            advance?.Invoke(size);
        }
        output?.Flush(true);
        sha.TransformFinalBlock(Array.Empty<byte>(), 0, 0);
        return Hex(sha.Hash!);
    }

    private void StoreReceipt(Copy copy, List<Item> items)
    {
        CheckHome();
        string body = json.Serialize(items);
        Atomic(Receipt(copy), body);
        copy.Receipt = Hash(body);
    }

    private List<Item> ReadReceipt(Copy copy)
    {
        var body = Read(Receipt(copy));
        Verify(Hash(body) == copy.Receipt);
        return json.Deserialize<List<Item>>(body);
    }

    private static ulong Space(string path, long size)
    {
        if (!GetDiskFreeSpaceEx(path, out ulong available, out _, out _)) throw new IOException("无法检查磁盘空间。", new Win32Exception());
        if (available < (ulong)size) throw new IOException("目标磁盘可用空间不足。");
        return available;
    }

    internal ulong Available => Space(Root, 0);

    private static void CheckLayout(List<Item> items)
    {
        foreach (var item in items)
            Check(item.Directory ? Categories.Contains(item.Name) : item.Name == Marker ||
                Regex.IsMatch(item.Name, @"\A(?:chats|images|voice|files)\\[a-f0-9]{64}\.bin\z"));
    }

    private void CheckRecords(string root, List<Item> items, CancellationToken cancel, bool checkQueue = false)
    {
        CheckLayout(items);
        var attachments = new Dictionary<string, string>();
        var required = new List<(string Room, string ClientId)>();
        foreach (var item in items)
        {
            cancel.ThrowIfCancellationRequested();
            if (item.Name == Marker || item.Directory) continue;
            string tag = VaultFiles.Validate(Path.Combine(root, item.Name), account, checkQueue ? required : null);
            if (Path.GetDirectoryName(item.Name) == "files")
                attachments.Add(Path.GetFileNameWithoutExtension(item.Name), tag);
        }
        // Match the authenticated room tag as well as the opaque per-message key.
        foreach (var (room, clientId) in required)
        {
            string key = Hash("pending-file:" + room + ":" + clientId).ToLowerInvariant();
            string tag = "pending-v1:" + Hash("pending-room:" + room).ToLowerInvariant();
            if (!attachments.TryGetValue(key, out string saved) || saved != tag)
                throw new InvalidOperationException("MISSING_ATTACHMENT");
        }
    }

    private ulong CheckSpace(string destination, long total, List<Item> items)
    {
        long receipts = checked(2097152L + items.Sum(i => 1024L + i.Name.Length * 8L));
        Space(metadata, receipts);
        long overhead = Paths.Equals(Path.GetPathRoot(metadata), Path.GetPathRoot(destination)) ? receipts : 0;
        return Space(destination, checked(total + 4096L * items.Count + 1048576 + overhead));
    }

    internal Migration Preview(string? parent)
    {
        proposed = null;
        Recover();
        bool reset = parent == null;
        Check(!reset || !Paths.Equals(Root, DefaultRoot));
        var destination = reset ? metadata : Parent(parent!);
        var items = Inventory(Root);
        CheckLayout(items);
        long total = items.Where(i => i.Name != Marker).Sum(i => i.Length);
        ulong free = CheckSpace(destination, total, items);
        if (reset && Exists(DefaultRoot))
        {
            var prior = state.Old.SingleOrDefault(c => Paths.Equals(c.Path, DefaultRoot));
            Check(prior != null);
            AssertOwned(prior!);
        }
        // Probe with an exclusive ephemeral file. Never truncate an existing path.
        using (var probe = new FileStream(Path.Combine(destination, "." + NewId() + ".tmp"),
            FileMode.CreateNew, FileAccess.Write, FileShare.None, 1, FileOptions.DeleteOnClose))
        {
            probe.WriteByte(0);
            probe.Flush(true);
        }
        var plan = new Migration { source = Root, bytes = total, free = free,
            Parent = reset ? null : destination, ParentIdentity = Identity(destination, true) };
        plan.target = reset ? DefaultRoot : Path.Combine(destination, "DuckyTwister-" + plan.token);
        if (!reset) Check(!Exists(plan.target));
        proposed = plan;
        return plan;
    }

    internal void Migrate(string? parent, Action<string, long, long> progress)
    {
        if (parent == null && Paths.Equals(Root, DefaultRoot)) return;
        Move(Preview(parent).token, progress, CancellationToken.None);
    }

    internal void Move(string token, Action<string, long, long> progress, CancellationToken cancel)
    {
        var plan = proposed;
        proposed = null;
        if (plan == null || plan.token != token) throw new InvalidOperationException("STALE");
        Recover();
        bool reset = plan.Parent == null;
        string destination = reset ? metadata : Parent(plan.Parent!);
        Check(Paths.Equals(plan.source, Root) && Identity(destination, true) == plan.ParentIdentity);
        var source = state.Active;
        var items = Inventory(Root);
        CheckLayout(items);
        long total = items.Where(i => i.Name != Marker).Sum(i => i.Length);
        CheckSpace(destination, total, items);
        var next = new Copy { Id = plan.token };
        next.Path = reset ? Archive(next) : plan.target;
        cancel.ThrowIfCancellationRequested();
        try
        {
            Initialize(next);
            state.Pending = next;
            Save(state);
            var old = state.Old.ToList();
            long done = 0;
            progress("copy", 0, total);
            AssertOwned(source);
            AssertOwned(next);
            foreach (var item in items)
            {
                cancel.ThrowIfCancellationRequested();
                string target = Path.Combine(next.Path, item.Name);
                if (item.Directory) continue;
                Folder(Path.GetDirectoryName(target)!);
                var original = Path.Combine(Root, item.Name);
                Folder(Path.GetDirectoryName(original)!);
                Check(Identity(original, false) == item.Identity);
                item.Hash = Transfer(original, item.Name == Marker ? null : target,
                    item.Name == Marker ? null : count => progress("copy", done += count, total));
                if (item.Name != Marker) File.SetLastWriteTimeUtc(target, new DateTime(item.Modified, DateTimeKind.Utc));
            }
            Verify(done == total);
            done = 0;
            progress("verify", 0, total);
            AssertOwned(next);
            var cloned = Inventory(next.Path);
            Verify(Same(items, cloned, false));
            for (int index = 0; index < items.Count; index++)
            {
                cancel.ThrowIfCancellationRequested();
                Item from = items[index], to = cloned[index];
                if (to.Directory) continue;
                to.Hash = Transfer(Path.Combine(next.Path, to.Name), null,
                    to.Name == Marker ? null : count => progress("verify", done += count, total));
                if (to.Name != Marker) Verify(to.Hash == from.Hash);
            }
            Verify(done == total);
            progress("inspect", 0, total);
            CheckRecords(next.Path, cloned, cancel, checkQueue: true);
            cancel.ThrowIfCancellationRequested();
            StoreReceipt(source, items);
            StoreReceipt(next, cloned);
            Save(state);
            cancel.ThrowIfCancellationRequested();
            progress("switch", total, total);
            AssertOwned(source);
            AssertOwned(next);
            Verify(Same(items, Inventory(Root), true) && Same(cloned, Inventory(next.Path), true));
            if (reset)
            {
                var prior = old.SingleOrDefault(c => Paths.Equals(c.Path, DefaultRoot));
                if (prior != null)
                {
                    AssertOwned(prior);
                    Directory.Move(prior.Path, Archive(prior));
                    prior.Path = Archive(prior);
                    Save(state);
                }
                Check(!Exists(DefaultRoot));
                Directory.Move(next.Path, DefaultRoot);
                next.Path = DefaultRoot;
                AssertOwned(next);
            }
            old.Add(source);
            Save(new Ledger { Owner = owner, Active = next, Old = old });
            AssertActive();
        }
        catch (OperationCanceledException)
        {
            Recover();
            // Recovery issues a receipt only for an intact, verified subset.
            if (state.Old.Any(c => c.Id == next.Id)) Clean(next.Path);
            throw;
        }
        catch
        {
            Recover();
            throw;
        }
    }

    private static void RemoveItem(string path, Item item)
    {
        using var handle = Open(path, item.Directory, true);
        Check(Identity(handle, item.Directory) == item.Identity);
        NoExtraStreams(path);
        using var stream = item.Directory ? null : new FileStream(handle, FileAccess.Read);
        if (stream != null)
        {
            using var sha = SHA256.Create();
            Verify(stream.Length == item.Length && Hex(sha.ComputeHash(stream)) == item.Hash);
        }
        int remove = 1;
        if (!SetFileInformationByHandle(handle, 4, ref remove, sizeof(int)))
            throw new IOException("无法安全清理旧副本。", new Win32Exception());
    }

    internal void Clean(string path)
    {
        Recover();
        var copy = state.Old.SingleOrDefault(c => Paths.Equals(c.Path, path));
        if (copy == null || Inside(Root, path) || Inside(path, Root)) throw new IOException("仅可清理列出的旧副本。");
        AssertOwned(copy);
        var receipt = ReadReceipt(copy);
        Verify(Same(receipt, Inventory(copy.Path), true));
        NoExtraStreams(copy.Path);
        foreach (var item in receipt) NoExtraStreams(Path.Combine(copy.Path, item.Name));
        // Refuse the whole operation on any discrepancy before deleting anything.
        foreach (var item in receipt.Where(i => !i.Directory))
        {
            var file = Path.Combine(copy.Path, item.Name);
            if (item.Name != Marker)
            {
                // Only VaultFiles-owned names and DTV1 records may be removed.
                // Foreign files present even before migration are not app data.
                Check(Regex.IsMatch(item.Name, @"\A(?:chats|images|voice|files)\\(?:[a-f0-9]{64}\.bin|[a-f0-9]{32}\.part)\z"));
                using var reader = new BinaryReader(File.OpenRead(file));
                Check(item.Length >= 4 && reader.ReadInt32() == 0x31565444);
            }
            Verify(Transfer(file, null, null) == item.Hash);
        }
        Check(receipt.Where(i => i.Directory).All(i => Categories.Contains(i.Name)));
        AssertOwned(copy);
        foreach (var item in receipt.Where(i => i.Name != Marker).OrderByDescending(i => i.Name.Length))
        {
            string target = Path.Combine(copy.Path, item.Name);
            Folder(Path.GetDirectoryName(target)!);
            RemoveItem(target, item);
        }
        RemoveItem(Path.Combine(copy.Path, Marker), receipt.Single(i => i.Name == Marker));
        RemoveItem(copy.Path, new Item { Directory = true, Identity = copy.Identity });
        state.Old.Remove(copy);
        Save(state);
    }
}
