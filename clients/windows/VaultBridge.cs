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
    private CancellationTokenSource? moving;
    private string? movingToken;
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
            if (action == "cancel")
            {
                // Cancellation must bypass the writer gate held by the migration.
                if (account == vaultOwner && movingToken == Field(args, "path")) moving?.Cancel();
                Reply(true);
                return;
            }
            string? selected = action == "preview" ? Field(args, "path") : null;
            if (action is "browse" or "relocate")
            {
                if (choosingFolder) { Reply(null, "BUSY"); return; }
                choosingFolder = true;
                try
                {
                    using var browser = new FolderBrowserDialog {
                        Description = action == "relocate"
                            ? "选择原来的 DuckyTwister-… 数据目录。仅可重新连接同一份数据。"
                            : "选择存储位置。确认迁移后将新建独立的数据文件夹。",
                        ShowNewFolderButton = action != "relocate"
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
                if (action == "move")
                {
                    moving = new CancellationTokenSource();
                    movingToken = Field(args, "path");
                }
                object? answer = await Task.Run(() =>
                {
                    if (activeVault == null || account != vaultOwner || action == "relocate")
                    {
                        activeVault = new LocalVault(home, account, action == "relocate" ? selected : null);
                        vaultOwner = account;
                    }
                    var vault = activeVault;
                    vault.AssertActive();
                    LocalVault.Migration? plan = null;
                    switch (action)
                    {
                        case "status": case "relocate": break;
                        case "open":
                            System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo
                            {
                                FileName = vault.Root, UseShellExecute = true, Verb = "open"
                            });
                            break;
                        case "browse": case "preview": case "default":
                            plan = vault.Preview(selected);
                            break;
                        case "move":
                            var clock = System.Diagnostics.Stopwatch.StartNew();
                            string stage = "";
                            vault.Move(movingToken!, (op, n, total) =>
                            {
                                if (op == stage && n < total && clock.ElapsedMilliseconds < 90) return;
                                stage = op; clock.Restart();
                                ((IProgress<(string,long,long)>)progress).Report((op,n,total));
                            }, moving!.Token);
                            break;
                        case "clean": vault.Clean(Field(args,"path")); break;
                        case "purge": VaultFiles.Purge(vault.Root); break;
                        default: return vaultFiles.Execute(vault.Root, account, action, args);
                    }
                    return (object)new { root=vault.Root, defaultRoot=vault.DefaultRoot, previous=vault.Previous, sizes=VaultFiles.Sizes(vault.Root), free=vault.Available, plan };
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
            finally
            {
                moving?.Dispose();
                moving = null;
                movingToken = null;
                vaultGate.Release();
            }
        }
        catch (Exception ex)
        {
            string code = ex switch
            {
                OperationCanceledException => "CANCELLED",
                InvalidOperationException e when e.Message is "STALE" or "MISSING_ATTACHMENT" => e.Message,
                InvalidDataException or CryptographicException or EndOfStreamException => "INTEGRITY",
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
