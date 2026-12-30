using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;

namespace DuckyTwister.Windows;

internal sealed partial class DuckyTwisterForm
{
    private const string VaultPrefix = "ducky:vault:";
    private readonly SemaphoreSlim vaultGate = new(1, 1);
    private readonly VaultFiles vaultFiles = new();
    private bool choosingFolder;
    private string? vaultOwner;
    private LocalVault? activeVault;

    private async void ReceiveVault(string input)
    {
        string id = "";
        try
        {
            var args = new JavaScriptSerializer { MaxJsonLength = 360000, RecursionLimit = 4 }
                .Deserialize<Dictionary<string,object>>(input);
            id = Field(args, "id");
            string account = Field(args, "account"), action = Field(args, "action");
            if (!Regex.IsMatch(id, @"\A[0-9a-f-]{36}\z") || !VaultFiles.IsHash(account) || preferenceFile == null) return;
            string? selected = null;
            if (action == "choose")
            {
                if (choosingFolder) { Reply(null, "BUSY"); return; }
                choosingFolder = true;
                try
                {
                    using var browser = new FolderBrowserDialog {
                        Description = "选择存储位置。将新建独立的数据文件夹，原数据会保留。",
                        ShowNewFolderButton = true
                    };
                    if (browser.ShowDialog(this) != DialogResult.OK) { Reply(null, "CANCELLED"); return; }
                    selected = browser.SelectedPath;
                }
                finally { choosingFolder = false; }
            }
            var home = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "DuckyTwister", "Store", Instance.Id(Path.GetDirectoryName(preferenceFile)!));
            await vaultGate.WaitAsync();
            try
            {
                if (IsDisposed || quitting) return;
                var progress = new Progress<(string Stage, long Done, long Total)>(p =>
                    PostDesktop(new { type = "ducky:vault", id, stage = p.Stage, done = p.Done, total = p.Total }));
                object? answer = await Task.Run(() =>
                {
                    if (activeVault == null || account != vaultOwner)
                    {
                        activeVault = new LocalVault(home, account);
                        vaultOwner = account;
                    }
                    var vault = activeVault;
                    vault.AssertActive();
                    switch (action)
                    {
                        case "status": break;
                        case "choose": case "reset":
                            var clock = System.Diagnostics.Stopwatch.StartNew();
                            string stage = "";
                            vault.Migrate(selected, (op, n, total) =>
                            {
                                if (op == stage && n < total && clock.ElapsedMilliseconds < 90) return;
                                stage = op; clock.Restart();
                                ((IProgress<(string,long,long)>)progress).Report((op,n,total));
                            });
                            break;
                        case "clean": vault.Clean(Field(args,"path")); break;
                        case "purge": VaultFiles.Purge(vault.Root); break;
                        default: return vaultFiles.Execute(vault.Root, account, action, args);
                    }
                    return (object)new { root=vault.Root, defaultRoot=vault.DefaultRoot, previous=vault.Previous, sizes=VaultFiles.Sizes(vault.Root) };
                });
                if (answer is byte[] raw)
                {
                    // Stay below the desktop JSON bridge limit. Never post bytes to a navigated document.
                    for (int offset = 0; offset < raw.Length; offset += 45000)
                    {
                        PostDesktop(new { type="ducky:vault", id, chunk=Convert.ToBase64String(raw, offset, Math.Min(45000,raw.Length-offset)) });
                        if ((offset / 45000) % 8 == 7) await Task.Yield();
                    }
                    Reply(raw.Length);
                }
                else Reply(answer);
            }
            finally { vaultGate.Release(); }
        }
        catch (Exception ex)
        {
            string code = ex switch
            {
                InvalidDataException or CryptographicException => "INTEGRITY",
                UnauthorizedAccessException or ArgumentException or NotSupportedException => "UNSAFE",
                IOException e when (e.HResult & 65535) is 112 or 39 => "SPACE",
                IOException e when e.Message.StartsWith("目标磁盘可用空间不足") => "SPACE",
                IOException e when e.Message.StartsWith("本地存储完整性校验失败") => "INTEGRITY",
                IOException e when e.Message.StartsWith("存储目录不安全") || e.Message.StartsWith("仅可清理列出的旧副本") => "UNSAFE",
                IOException => "UNAVAILABLE",
                _ => "FAILED"
            };
            Reply(null, code);
        }
        void Reply(object? result, string? error=null)
        {
            if (id.Length == 36) PostDesktop(new { type = "ducky:vault", id, result, error });
        }
    }
}
