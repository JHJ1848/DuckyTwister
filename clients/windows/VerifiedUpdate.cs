using System.Diagnostics;
using System.Net.Http;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using System.Text.RegularExpressions;

namespace DuckyTwister.Windows;

internal sealed partial class DuckyTwisterForm
{
    private CancellationTokenSource? updateCancellation;
    private void UpdateStatus(string status, long received = 0) =>
        TransferEvent("ducky-update", new { status, received });

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct TrustFile
    {
        public uint Size;
        [MarshalAs(UnmanagedType.LPWStr)] public string Path;
        public IntPtr Handle, Subject;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct TrustData
    {
        public uint Size;
        public IntPtr Policy, Client;
        public uint Ui, Revoke, Choice;
        public IntPtr File;
        public uint State;
        public IntPtr StateData, Url;
        public uint Flags, Context;
        public IntPtr Settings;
    }

    [DllImport("wintrust.dll", ExactSpelling = true)]
    private static extern int WinVerifyTrust(IntPtr window, ref Guid action, ref TrustData data);

    private static byte[]? TrustedSigner(string path)
    {
        var action = new Guid("00AAC56B-CD44-11D0-8CC2-00C04FC295EE");
        var file = new TrustFile { Size = (uint)Marshal.SizeOf<TrustFile>(), Path = path };
        var data = new TrustData { Size = (uint)Marshal.SizeOf<TrustData>(), Ui = 2, Revoke = 1,
            Choice = 1, Flags = 0x80, File = Marshal.AllocHGlobal((int)file.Size) };
        Marshal.StructureToPtr(file, data.File, false);
        try
        {
            if (WinVerifyTrust(new IntPtr(-1), ref action, ref data) != 0) return null;
            using var certificate = X509Certificate.CreateFromSignedFile(path);
            return certificate.GetRawCertData();
        }
        catch (CryptographicException) { return null; }
        finally
        {
            Marshal.DestroyStructure<TrustFile>(data.File);
            Marshal.FreeHGlobal(data.File);
        }
    }

    private static int Numeric(Dictionary<string, object> input, string key) =>
        input.TryGetValue(key, out var value) && value is int number ? number : -1;

    private async Task DownloadUpgrade(Dictionary<string, object> requested)
    {
        if (updateCancellation != null) return;
        using var cancellation = new CancellationTokenSource(TimeSpan.FromMinutes(5));
        updateCancellation = cancellation;
        var token = cancellation.Token;
        string? directory = null;
        try
        {
            var running = Application.ExecutablePath;
            var signer = await Task.Run(() => TrustedSigner(running), token);

            // Embed the release origin in the signed executable. A replaced site/build.json cannot redirect the updater.
            using var settings = typeof(DuckyTwisterForm).Assembly.GetManifestResourceStream("public-build.json")
                ?? throw new CryptographicException();
            using var reader = new StreamReader(settings, Encoding.UTF8);
            var local = transferJson.Deserialize<Dictionary<string, object>>(reader.ReadToEnd());
            string origin = Field(local, "origin"), track = Field(local, "track"), version = Field(requested, "version");
            int current = Numeric(local, "build"), build = Numeric(requested, "build"), size = Numeric(requested, "size");
            var expected = Field(requested, "sha256");
            if (!Uri.TryCreate(origin, UriKind.Absolute, out var endpoint) || endpoint.Scheme != Uri.UriSchemeHttps ||
                endpoint.HostNameType != UriHostNameType.Dns || !endpoint.Host.Contains(".") || endpoint.UserInfo != "" ||
                endpoint.Query != "" || endpoint.Fragment != "" || endpoint.AbsolutePath is not ("/" or "/ducky") ||
                Field(local, "channel") is not ("release" or "candidate") || track is not ("stable" or "beta" or "dev") ||
                track != Field(requested, "track") || current < 1 || build <= current || build > 65535 ||
                FileVersionInfo.GetVersionInfo(running).FileVersion != Field(local, "version") + "." + current ||
                !Regex.IsMatch(version, @"\A(?:0|[1-9][0-9]{0,4})(?:\.(?:0|[1-9][0-9]{0,4})){2}\z") ||
                !Version.TryParse(version, out var candidate) || candidate.Major > 65535 || candidate.Minor > 65535 ||
                candidate.Build > 65535 || candidate < Version.Parse(Field(local, "version")) ||
                !Regex.IsMatch(expected, @"\A[a-f0-9]{64}\z") || size is <= 0 or > 268435456)
                throw new CryptographicException();
            // Release builds always require a trusted Authenticode publisher.
            // Test builds additionally support independently signed distribution manifests.
            bool feedOnly = signer == null && Field(local, "channel") == "candidate";
            if (signer == null && !feedOnly) { UpdateStatus("unsigned"); return; }
            var source = Field(requested, "source");
            var github = source == "github";
            if ((requested.ContainsKey("source") && requested["source"] is not string) ||
                source is not ("" or "server" or "github") || (source != "server" && requested.ContainsKey("origin")) ||
                (source == "" && requested.ContainsKey("envelope"))) throw new CryptographicException();
            int sequence = 0;
            long expires = long.MaxValue;
            if (source == "server" && (requested.ContainsKey("origin") || requested.ContainsKey("envelope")))
            {
                var envelope = Field(requested, "envelope");
                var feed = VerifyFeed(envelope, track, out sequence, out expires);
                origin = AuthorizedService(feed, Field(requested, "origin"));
                // Reject stale routing instructions before connecting to a replacement server.
                RememberFeed(track, sequence, envelope);
            }
            string api = origin + "/api/updates/windows";
            using var http = new HttpClient(new HttpClientHandler { AllowAutoRedirect = false, UseCookies = false,
                UseDefaultCredentials = false, PreAuthenticate = false, CheckCertificateRevocationList = true })
                { MaxResponseContentBufferSize = 65536 };
            http.DefaultRequestHeaders.CacheControl = new System.Net.Http.Headers.CacheControlHeaderValue { NoCache = true };
            Dictionary<string, object> latest;
            if (feedOnly && !github)
            {
                // A catalog or a renderer-supplied hash alone never authorizes execution.
                using var reply = await http.GetAsync(origin + "/update-feed-" + track + ".json", token);
                reply.EnsureSuccessStatusCode();
                var receipt = (await reply.Content.ReadAsStringAsync()).Trim();
                var proof = VerifyFeed(receipt, track, out sequence, out expires);
                var signed = (Dictionary<string, object>)proof["updates"];
                if (!signed.TryGetValue("windows", out var row) || row is not Dictionary<string, object> bound ||
                    Field(bound, "track") != track || Field(bound, "version") != version ||
                    Numeric(bound, "build") != build || Numeric(bound, "size") != size || Field(bound, "sha256") != expected)
                    throw new CryptographicException();
                RememberFeed(track, sequence, receipt);
            }
            string url;
            if (github)
            {
                var feed = VerifyFeed(Field(requested, "envelope"), track, out sequence, out expires);
                var updates = (Dictionary<string, object>)feed["updates"];
                if (!updates.TryGetValue("windows", out var entry) || entry is not Dictionary<string, object> windows)
                    throw new CryptographicException();
                latest = windows;
                url = $"https://github.com/JHJ1848/DuckyTwister/releases/download/v{version}-{track}.{build}/DuckyTwister-Windows-x64.exe";
            }
            else
            {
                using var catalog = await http.GetAsync($"{api}?track={track}&version={Field(local, "version")}&build={current}", token);
                catalog.EnsureSuccessStatusCode();
                var response = transferJson.Deserialize<Dictionary<string, object>>(await catalog.Content.ReadAsStringAsync());
                if (Field(response, "status") != "available" || !response.TryGetValue("update", out var item) ||
                    item is not Dictionary<string, object> serverUpdate) throw new CryptographicException();
                latest = serverUpdate;
                url = $"{api}/{track}/{version}.{build}.exe";
            }
            if (Field(latest, "track") != track || Field(latest, "version") != version ||
                Numeric(latest, "build") != build || Numeric(latest, "size") != size ||
                Field(latest, "sha256") != expected) throw new CryptographicException();
            if (github) RememberFeed(track, sequence, Field(requested, "envelope"));

            if (expires <= DateTimeOffset.UtcNow.ToUnixTimeSeconds()) throw new CryptographicException();
            UpdateStatus("downloading");
            directory = Path.Combine(Path.GetTempPath(), "DuckyUpdate-" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(directory);
            string path = Path.Combine(directory, "DuckyTwisterSetup.exe");
            async Task<HttpResponseMessage> Download()
            {
                try { return await FetchInstaller(http, url, github, token); }
                catch (HttpRequestException) when (github && !token.IsCancellationRequested)
                {
                    // Same signed digest, compiled service only. No arbitrary redirects.
                    return await FetchInstaller(http, $"{api}/{track}/{version}.{build}.exe", false, token);
                }
            }
            using var download = await Download();
            if (download.Content.Headers.ContentLength is long length && length != size) throw new InvalidDataException();
            using (var input = await download.Content.ReadAsStreamAsync())
            using (var output = new FileStream(path, FileMode.CreateNew, FileAccess.Write, FileShare.None, 65536, true))
            {
                var timer = Stopwatch.StartNew();
                var buffer = new byte[65536];
                int n;
                while ((n = await input.ReadAsync(buffer, 0, buffer.Length, token)) != 0)
                {
                    if (output.Position + n > size) throw new InvalidDataException();
                    await output.WriteAsync(buffer, 0, n, token);
                    if (timer.ElapsedMilliseconds > 150) { UpdateStatus("downloading", output.Position); timer.Restart(); }
                }
                if (output.Length != size) throw new InvalidDataException();
            }
            UpdateStatus("verifying", size);
            // Keep writers and renames excluded from verification until CreateProcess has opened the image.
            using var guard = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read);
            await Task.Run(() =>
            {
                using var hash = SHA256.Create();
                string actual = BitConverter.ToString(hash.ComputeHash(guard)).Replace("-", "").ToLowerInvariant();
                if (actual != expected || (feedOnly ? sequence <= 0 :
                    signer == null || TrustedSigner(path) is not byte[] publisher || !publisher.SequenceEqual(signer)))
                    throw new CryptographicException();
                var info = FileVersionInfo.GetVersionInfo(path);
                if (info.FileVersion != version + "." + build || info.Comments != track ||
                    info.ProductName?.StartsWith("Ducky Twister", StringComparison.Ordinal) != true)
                    throw new CryptographicException();
            }, token);
            token.ThrowIfCancellationRequested();
            if (expires <= DateTimeOffset.UtcNow.ToUnixTimeSeconds()) throw new CryptographicException();
            string confirm = language switch
            {
                "zh-CN" => "启动已验证的安装程序？",
                "zh-TW" => "啟動已驗證的安裝程式？",
                "ja" => "確認済みのインストーラーを起動しますか？",
                "ko" => "검증된 설치 프로그램을 실행할까요?",
                _ => "Launch the verified installer?"
            };
            if (feedOnly) confirm = language == "zh-CN"
                ? "已验证项目签名和安装包摘要。此测试包无 Windows 发布者签名。是否保存草稿并覆盖升级？"
                : "Project signature and package verified. This test package has no Windows publisher signature. Save drafts and update?";
            if (!FocusedHere || MessageBox.Show(this, confirm + "\n" + Brand + "  " + version + " (" + build + ")\n\n" + AppContext.BaseDirectory,
                Brand, MessageBoxButtons.OKCancel, MessageBoxIcon.Question, MessageBoxDefaultButton.Button2) != DialogResult.OK)
            { UpdateStatus("cancelled"); return; }
            token.ThrowIfCancellationRequested();
            if (expires <= DateTimeOffset.UtcNow.ToUnixTimeSeconds()) throw new CryptographicException();
            string root = AppContext.BaseDirectory.TrimEnd('\\');
            bool replace = File.Exists(Path.Combine(root, Instance.Marker)) && !File.Exists(Path.Combine(root, Instance.TestMarker));
            var args = replace ? "/S /RELAUNCH=1 /UPDATEINSTANCE=\"" + root + "\"" : "";
            using var installer = Process.Start(new ProcessStartInfo(path, args) { UseShellExecute = false, WorkingDirectory = directory });
            if (installer == null) throw new InvalidOperationException();
            directory = null;
            UpdateStatus("installing", size);
            if (replace) RequestExit();
        }
        catch (OperationCanceledException) { UpdateStatus("cancelled"); }
        catch (CryptographicException) { UpdateStatus("untrusted"); }
        catch (Exception) { UpdateStatus("failed"); }
        finally
        {
            updateCancellation = null;
            if (directory != null)
            {
                try { File.Delete(Path.Combine(directory, "DuckyTwisterSetup.exe")); Directory.Delete(directory); }
                catch (Exception ex) when (PreferenceError(ex)) { }
            }
        }
    }
}
