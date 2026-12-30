using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;

namespace DuckyTwister.Windows;

// Invoked only on the serialized background vault queue. DPAPI binds the ciphertext
// to this Windows login. The path key, account and response metadata are authenticated.
internal sealed class VaultFiles
{
    private const int Magic = 0x31565444, Max = 17 * 1024 * 1024, Block = 240000;
    private static readonly string[] Categories = { "chats", "images", "voice", "files" };
    private static readonly string State = new('0', 64);
    private MemoryStream? buffer;
    private string writing = "";
    internal static bool IsHash(string key) => Regex.IsMatch(key, @"\A[a-f0-9]{64}\z");
    private static string Folder(string root, string kind)
    {
        if (!Categories.Contains(kind)) throw new ArgumentException();
        var path = Path.Combine(root, kind);
        if (!Directory.Exists(path)) Directory.CreateDirectory(path);
        Check(path);
        return path;
    }
    private static void Check(string path)
    {
        if ((File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0) throw new UnauthorizedAccessException();
    }
    private static IEnumerable<FileInfo> Entries(string root, string kind)
    {
        foreach (var item in new DirectoryInfo(Folder(root,kind)).EnumerateFiles("*.bin"))
        {
            if (item.Extension != ".bin" || !IsHash(Path.GetFileNameWithoutExtension(item.Name))) continue;
            Check(item.FullName);
            yield return item;
        }
    }
    internal static Dictionary<string,long> Sizes(string root) =>
        Categories.ToDictionary(kind=>kind,kind=>Entries(root, kind).Sum(x=>x.Length));

    private static void Trim(string root, string kind, bool clear)
    {
        long left = kind == "files" ? 128L << 20 : 48L << 20;
        int count = 2048;
        foreach (var file in Entries(root,kind).OrderByDescending(f=>f.LastWriteTimeUtc))
        {
            if (file.Name == State+".bin") continue;
            left -= file.Length;
            if (!clear && left >= 0 && --count >= 0) continue;
            if (file.Length < 4) continue;
            using (var r = new BinaryReader(file.OpenRead())) if (r.ReadInt32()!=Magic) continue;
            file.Delete();
        }
    }
    internal static void Purge(string root)
    {
        foreach (var kind in Categories) Trim(root, kind, true);
    }

    private int writes;
    internal object? Execute(string root,string account,string action,Dictionary<string,object> args)
    {
        string Field(string k) => args.TryGetValue(k,out var value) && value is string s ? s : "";
        int Number(string k) => args.TryGetValue(k,out var value) && value is int n ? n : -1;
        var key = Field("key");
        var kind = Field("category");
        if (!IsHash(key) || (key == State && kind != "chats")) throw new ArgumentException();
        var dir = Folder(root,kind);
        string file = Path.Combine(dir, key+".bin");
        if (File.Exists(file)) Check(file);
        byte[] Entropy(string tag,string mime) => Encoding.UTF8.GetBytes(account+"|"+kind+"|"+key+"|"+tag+"|"+mime);
        if (action == "head" || action == "get")
        {
            if (!File.Exists(file)) return null;
            using var r = new BinaryReader(File.OpenRead(file));
            if (r.BaseStream.Length > Max + 65536 || r.ReadInt32()!=Magic) throw new InvalidDataException();
            string tag = r.ReadString(), mime = r.ReadString();
            if (tag.Length>160 || mime.Length>160) throw new InvalidDataException();
            if (action=="head") return new {tag,mime};
            if (tag!=Field("tag") || mime!=Field("mime")) return null;
            return ProtectedData.Unprotect(r.ReadBytes((int)(r.BaseStream.Length-r.BaseStream.Position)),Entropy(tag,mime),DataProtectionScope.CurrentUser);
        }
        if (action!="put") throw new ArgumentException();
        string tx=Field("tx"), etag=Field("tag"), type=Field("mime");
        int offset=Number("offset"), total=Number("size");
        if (tx.Length!=36 || total is <1 or >Max || etag.Length>160 || type.Length>160 ||
            etag.Contains("|") || type.Contains("|")) throw new ArgumentException();
        byte[] block=Convert.FromBase64String(Field("chunk"));
        if (block.Length is <1 or >Block || offset<0 || offset>total-block.Length) throw new InvalidDataException();
        string identity=account+kind+key+tx+":"+total+":"+etag+"|"+type;
        if (offset==0)
        {
            buffer?.Dispose();
            buffer = new MemoryStream();
            writing=identity;
        }
        if (buffer==null || writing!=identity || buffer.Length!=offset) throw new InvalidDataException();
        buffer.Write(block,0,block.Length);
        if (buffer.Length!=total) return true;
        using var completed=buffer;
        buffer=null;
        byte[] encrypted=ProtectedData.Protect(completed.ToArray(),Entropy(etag,type),DataProtectionScope.CurrentUser);
        var temp=Path.Combine(dir,Guid.NewGuid().ToString("N")+".part");
        try
        {
            using (var stream=new FileStream(temp,FileMode.CreateNew,FileAccess.Write,FileShare.None))
            using (var writer=new BinaryWriter(stream))
            {
                writer.Write(Magic); writer.Write(etag); writer.Write(type); writer.Write(encrypted);
                writer.Flush(); stream.Flush(true);
            }
            if (File.Exists(file)) File.Replace(temp,file,null);
            else File.Move(temp,file);
        }
        finally { if(File.Exists(temp))File.Delete(temp); }
        if (key!=State && (total>=524288 || ++writes%16==1)) Trim(root, kind, false);
        return true;
    }
}
