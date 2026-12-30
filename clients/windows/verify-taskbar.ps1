# Exercise real STA COM and injected failures in a disposable build, with no real tray registration.
# Only the test copy is instrumented. The packaged client has no probe switches.
$ErrorActionPreference = 'Stop'
$base = (Get-Item -LiteralPath $PSScriptRoot).FullName
$root = (Resolve-Path (Join-Path $base '..\..')).Path
$test = Join-Path $root ('output\tray-test-' + [guid]::NewGuid().ToString('N'))
$client = Join-Path $test 'clients\windows'
New-Item -ItemType Directory -Path $client,(Join-Path $test 'assets') | Out-Null
Get-ChildItem -LiteralPath $base -File | Where-Object Extension -in '.cs','.csproj','.manifest' | Copy-Item -Destination $client
foreach ($name in 'icon.ico','tray-dark.png','tray-light.png') {
    Copy-Item -LiteralPath (Join-Path $root "assets\$name") -Destination (Join-Path $test 'assets')
}
$tray = Join-Path $client 'TrayShell.cs'
$source = Get-Content -LiteralPath $tray -Raw
$notify = '    [DllImport("shell32.dll", CharSet = CharSet.Unicode)]' + "`n" + '    private static extern bool Shell_NotifyIcon(uint operation, ref Notice data);'
$source = $source.Replace("`r`n","`n")
if (-not $source.Contains($notify) -or -not $source.Contains('Activator.CreateInstance(type)')) {
    throw 'Taskbar probe no longer matches the native source'
}
$source = $source.Replace($notify, '    private static bool Shell_NotifyIcon(uint operation, ref Notice data) => true;')
$source = $source.Replace('Activator.CreateInstance(type)', 'ProbeCreate(type)')
$source = $source.Replace('created.HrInit() < 0','ProbeResult(created.HrInit(), "hrinit") < 0')
$source = $source.Replace('taskbar.SetOverlayIcon(Handle, icon, words[8] + " " + badge) < 0',
    'ProbeResult(taskbar.SetOverlayIcon(Handle, icon, words[8] + " " + badge), "overlay") < 0')
Set-Content -LiteralPath $tray -Value $source -Encoding utf8NoBOM
@'
using System.Reflection;
using System.Runtime.InteropServices;
namespace DuckyTwister.Windows;

internal sealed partial class DuckyTwisterForm
{
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr hwnd);
    private static string scenario = "";
    private static int attempts;
    private static object ProbeCreate(Type type)
    {
        attempts++;
        if (scenario == "nointerface") throw new COMException("test", unchecked((int)0x80004002));
        if (scenario == "invalidcast") throw new InvalidCastException("test");
        return Activator.CreateInstance(type);
    }

    private static int ProbeResult(int hr, string stage) =>
        scenario == stage ? unchecked((int)0x80004002) : hr;

    [STAThread]
    static int Main(string[] args)
    {
        scenario = args[0];
        Environment.SetEnvironmentVariable("DUCKYTWISTER_TEST_NO_NOTIFICATIONS", null);
        var site = Path.Combine(AppContext.BaseDirectory, "site");
        Directory.CreateDirectory(site);
        File.WriteAllText(Path.Combine(site,"index.html"), "<meta http-equiv='Content-Security-Policy' content=\"default-src 'none'\"><p id='ready'>Local startup probe</p>");
        Application.EnableVisualStyles();
        using var form = new DuckyTwisterForm();
        var hwnd = form.Handle;
        _ = form.view.Handle;
        int result = 1;
        form.BeginInvoke((Action)(async () =>
        {
            var setState = typeof(Control).GetMethod("SetState", BindingFlags.NonPublic | BindingFlags.Instance)!;
            void Check(bool ok, string label) { if (!ok) throw new Exception(label); }
            void Notify(int id)
            {
                var m = Message.Create(hwnd, id, IntPtr.Zero, IntPtr.Zero);
                form.TrayMessageReceived(ref m);
            }
            try
            {
                // Exercise the non-quiet visible code path while keeping the actual HWND invisible.
                setState.Invoke(form, new object[] { 2, true });
                Check(form.Visible && !form.quietTest && !IsWindowVisible(hwnd) && form.ShowInTaskbar, "window isolation");
                if (scenario != "late") Notify(TaskbarButtonCreated);
                await form.LoadSiteAsync(Path.Combine(AppContext.BaseDirectory,"profile-" + scenario));
                if (scenario == "late")
                {
                    Check(attempts == 0, "COM activated before button creation");
                    Notify(TaskbarButtonCreated);
                }
                var core = form.view.CoreWebView2;
                for (int i=0; i<100; i++)
                {
                    if ((await core.ExecuteScriptAsync("!!document.querySelector('#ready')")) == "true") break;
                    await Task.Delay(50);
                }
                Check((await core.ExecuteScriptAsync("!!document.querySelector('#ready')")) == "true", "site unavailable");
                Check(form.trayVisible && !IsWindowVisible(hwnd), "unexpected shell visibility");
                bool failed = scenario != "real" && scenario != "late";
                Check(attempts == 1 && (form.taskbar == null) == failed, "unexpected initialization");
                for (int i=1; i<=20; i++)
                {
                    form.unread = i;
                    form.RefreshTray();
                    Notify(TaskbarButtonCreated);
                }
                Check(attempts == 1 && form.badge == 20 && (form.taskbar == null) == failed, "repeated initialization or update failure");
                form.privacy = true;
                form.RefreshTray();
                Check(form.badge == 0 && attempts == 1, "privacy did not clear badge");
                string initial = scenario;
                scenario = "real";
                Notify(TaskbarCreated);
                Check(form.taskbar == null && attempts == 1, "must wait for new button");
                Notify(TaskbarButtonCreated);
                Check(form.taskbar != null && attempts == 2 && !IsWindowVisible(hwnd), "Explorer recovery");
                if (initial == "real")
                {
                    // Real WinForms close/click ordering, isolated from the user's account and tray.
                    var commands = new List<TrayMenu.Command>();
                    var menu = form.trayMenu = new TrayMenu("zh-CN", 144, true, form.Icon, command =>
                    {
                        commands.Add(command);
                        if (command == TrayMenu.Command.Quit) form.QueueTrayAction(command);
                    }) { Opacity = 0, DropShadowEnabled = false };
                    int closed = 0;
                    menu.Closed += (_, _) => closed++;
                    menu.RefreshState(false, false, false, false);
                    var rows = menu.Items.OfType<ToolStripMenuItem>().ToArray();
                    Check(rows.Length == 6 && rows.Count(item => item.Enabled) == 2, "signed-out actions");
                    menu.RefreshState(true, true, true, false);
                    Check(rows[1].Checked && !rows[2].Checked, "notification switches");
                    foreach (var row in rows)
                    {
                        menu.OpenAt(new Point(1,1));
                        Check(menu.ClientRectangle.Contains(row.Bounds), "clipped tray action");
                        row.PerformClick();
                        if (menu.Visible) menu.Close();
                        Check(!menu.IsDisposed && !form.exitPending, "synchronous menu disposal or exit");
                    }
                    Check(closed == rows.Length && commands.SequenceEqual(Enum.GetValues(typeof(TrayMenu.Command)).Cast<TrayMenu.Command>()),
                        "tray action ordering");
                    await Task.Yield();
                    Check(form.exitPending, "deferred tray exit was not requested");
                    form.HandleTrayCommand("{\"action\":\"readyToExit\"}");
                    Check(menu.IsDisposed && form.IsDisposed, "menu lifetime must follow the window");
                    Console.WriteLine("Tray: 6 open/close cycles, logout action and deferred quit passed");
                }
                Console.WriteLine(initial + ": local WebView started, non-quiet, 20 updates, privacy clear, one activation per Explorer, recovered");
                result = 0;
            }
            catch(Exception ex) { Console.Error.WriteLine(ex.ToString()); }
            finally
            {
                if (!form.IsDisposed) setState.Invoke(form,new object[] { 2,false });
                form.Dispose();
                if(form.taskbar != null) result=1;
                Application.ExitThread();
            }
        }));
        Application.Run();
        return result;
    }
}

'@ | Set-Content -LiteralPath (Join-Path $client 'Probe.cs') -Encoding utf8NoBOM
$bin = Join-Path $test 'bin'
dotnet publish (Join-Path $client 'DuckyTwister.Windows.csproj') -c Release -r win-x64 "-p:StartupObject=DuckyTwister.Windows.DuckyTwisterForm" "-p:OutputType=Exe" -p:NuGetAudit=false --artifacts-path (Join-Path $test 'build') -o $bin --nologo
if ($LASTEXITCODE) {throw 'Build failed'}
$cases = @('real','late','nointerface','invalidcast','hrinit','overlay')
foreach ($case in $cases) {
    $info = [Diagnostics.ProcessStartInfo]::new((Join-Path $bin 'DuckyTwister.exe'), $case)
    $info.WorkingDirectory = $bin
    $info.UseShellExecute = $false
    $info.WindowStyle = 'Hidden'
    $info.CreateNoWindow = $true
    $info.RedirectStandardOutput = $true
    $info.RedirectStandardError = $true
    $info.Environment['TEMP'] = $test
    $info.Environment['TMP'] = $test
    $p = [Diagnostics.Process]::Start($info)
    if (!$p.WaitForExit(30000)) { $p.Kill(); throw "probe timeout $case" }
    $p.StandardOutput.ReadToEnd().Trim()
    if ($p.ExitCode) {throw "probe failed $case $($p.StandardError.ReadToEnd())"}
    $p.Dispose()
}
$entry = Get-Item -LiteralPath $test -Force
if ($entry.Parent.FullName -ne (Join-Path $root 'output') -or $entry.Name -notmatch '^tray-test-[a-f0-9]{32}$' -or
    $entry.LinkType -or (Get-ChildItem -LiteralPath $test -Recurse -Force | Where-Object LinkType)) {
    throw 'Refusing to clean up an unexpected directory or link.'
}
# WebView2 may release its isolated profile shortly after the host process exits.
for ($attempt = 0; $attempt -lt 20; $attempt++) {
    try { Remove-Item -LiteralPath $entry.FullName -Recurse -Force; break }
    catch [System.IO.IOException] {
        if ($attempt -eq 19) { throw }
        Start-Sleep -Milliseconds 300
    }
}
