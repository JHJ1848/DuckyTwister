using System;
using System.Collections.Generic;
using System.Drawing;
using System.Runtime.InteropServices;
using System.IO;
using System.Reflection;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

internal static class WindowsRuntime
{
    [STAThread]
    private static int Main()
    {
        Application.SetUnhandledExceptionMode(UnhandledExceptionMode.ThrowException);
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        Application.Idle += RunOnce;
        Environment.ExitCode = 1;
        Application.Run();
        return Environment.ExitCode;
    }

    private static async void RunOnce(object sender, EventArgs args)
    {
        Application.Idle -= RunOnce;
        try
        {
            var check = Check();
            if (await Task.WhenAny(check, Task.Delay(45000)) != check)
                throw new TimeoutException("No response from test WebView2.");
            await check;
            Environment.ExitCode = 0;
        }
        catch (Exception e) { Console.Error.WriteLine(e); }
        finally { Application.ExitThread(); }
    }

    private static async Task Check()
    {
        var root = AppDomain.CurrentDomain.BaseDirectory;
        var app = Assembly.LoadFrom(Path.Combine(root, "DuckyTwister.exe"));
        var profiles = CheckInstances(app, root);
        using (var manifest = app.GetManifestResourceStream("public-build.json"))
        {
            if (manifest == null) throw new Exception("Missing pinned release metadata");
            using (var data = new System.IO.StreamReader(manifest))
                if (data.ReadToEnd() != File.ReadAllText(Path.Combine(root, "site", "build.json")))
                    throw new Exception("Embedded upgrade source differs from the site");
        }
        var publicKey = Path.Combine(root, "site", "update-public.json");
        using (var pinned = app.GetManifestResourceStream("update-public.json"))
        {
            if (File.Exists(publicKey) != (pinned != null)) throw new Exception("Missing update key");
            if (pinned != null)
                using (var data = new StreamReader(pinned))
                    if (data.ReadToEnd() != File.ReadAllText(publicKey))
                        throw new Exception("Embedded update key differs from the site");
        }
        foreach (var name in new[] { "tray-light.png", "tray-dark.png" })
        {
            using (var source = app.GetManifestResourceStream(name))
            {
                if (source == null) throw new Exception("Missing tray resource: " + name);
                using (var icon = new Bitmap(source))
                    if (icon.Width != 32 || icon.Height != 32) throw new Exception("Unexpected tray icon size");
            }
        }
        var formType = app.GetType("DuckyTwister.Windows.DuckyTwisterForm", true);
        var opened = new List<Uri>();
        Action<Uri> fakeBrowser = uri => opened.Add(uri);
        var instance = Activator.CreateInstance(formType,
            BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic,
            null, new object[] { fakeBrowser }, null);
        using (var form = (Form)instance)
        {
            var view = (WebView2)form.Controls[0];
            var parentHandle = form.Handle;
            var childHandle = view.Handle;
            if (form.Visible || view.Visible) throw new Exception("Expected a non-visible control tree");
            var init = formType.GetMethod("LoadSiteAsync", BindingFlags.Instance | BindingFlags.NonPublic);
            await (Task)init.Invoke(form, new object[] { profiles[0] });
            var core = view.CoreWebView2;
            core.PermissionRequested += (s, e) => e.State = CoreWebView2PermissionState.Deny;
            core.Settings.AreDefaultScriptDialogsEnabled = false;
            Console.WriteLine("Microsoft Edge WebView2 {0}", core.Environment.BrowserVersionString);
            await AssertScript(core, @"location.href === 'https://app.duckytwister.local/index.html?native=windows'
                && !!document.querySelector('.login, .shell')", "Default login or shell entry");
            await CheckChrome(form, core);
            await core.ExecuteScriptAsync(@"chrome.webview.addEventListener('message', e => {
                if (e.data.type === 'ducky:tray' && e.data.action === 'state') window.desktopState=e.data;
            });chrome.webview.postMessage('ducky:tray:'+JSON.stringify({action:'get'}))");
            await AssertScript(core, "window.desktopState && desktopState.hidden && desktopState.closeMode==='tray' && desktopState.restoreBounds && !desktopState.bossKey && !desktopState.autoStart", "Tray settings defaults");
            await core.ExecuteScriptAsync("chrome.webview.postMessage('ducky:tray:'+JSON.stringify({action:'settings',closeMode:'ask',startHidden:true}))");
            await AssertScript(core, "desktopState.closeMode==='ask' && desktopState.startHidden", "Tray settings round trip");
            await core.ExecuteScriptAsync("chrome.webview.postMessage('ducky:tray:'+JSON.stringify({action:'settings',closeMode:'tray',startHidden:false}))");
            await AssertScript(core, "desktopState.closeMode==='tray' && !desktopState.startHidden", "Tray settings reset");
            Console.WriteLine("Tray bridge reported hidden state and accepted isolated close preferences.");
            await AssertScript(core, @"(() => {
                const login = document.querySelector('.login form');
                const submit = document.querySelector('.login button[type=submit]');
                const controls = document.querySelector('.window-controls');
                const remember = document.querySelector('.auth-remember input');
                if (!login || !submit || !controls || !remember) return false;
                const box = submit.getBoundingClientRect();
                return box.bottom <= innerHeight && box.top >= 0 && box.width > 150 &&
                       controls.getBoundingClientRect().bottom < remember.getBoundingClientRect().top &&
                       document.documentElement.scrollWidth <= innerWidth + 1;
            })()", "Login actions and integrated frame remain in bounds");
            Console.WriteLine("WebView2 audio muted: " + core.IsMuted);
            await core.ExecuteScriptAsync("localStorage.setItem('profile-sentinel', 'first'); document.cookie='probe=first; Secure; SameSite=Strict'");
            using (var second = (Form)Activator.CreateInstance(formType,
                BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic, null, new object[] { fakeBrowser }, null))
            {
                var child = (WebView2)second.Controls[0];
                var parentWindow = second.Handle;
                var childWindow = child.Handle;
                await (Task)init.Invoke(second, new object[] { profiles[1] });
                var other = child.CoreWebView2;
                other.PermissionRequested += (s, e) => e.State = CoreWebView2PermissionState.Deny;
                other.Settings.AreDefaultScriptDialogsEnabled = false;
                await AssertScript(other, @"!!document.querySelector('.login, .shell') &&
                    localStorage.getItem('profile-sentinel') === null && !document.cookie.includes('probe=first')", "Separate WebView2 profile");
                await other.ExecuteScriptAsync("localStorage.setItem('profile-sentinel', 'second'); document.cookie='probe=second; Secure; SameSite=Strict'");
                await AssertScript(other, "localStorage.getItem('profile-sentinel') === 'second' && document.cookie.includes('probe=second')", "Second session");
                await AssertScript(core, "localStorage.getItem('profile-sentinel') === 'first' && document.cookie.includes('probe=first')", "Original session");
                if (second.Visible || child.Visible || second.Handle != parentWindow || child.Handle != childWindow)
                    throw new Exception("Second WebView2 window became visible or changed handles");
                Console.WriteLine("Two simultaneous hidden WebView2 environments kept cookies and local storage separate.");
            }
            if (Environment.GetEnvironmentVariable("DUCKYTWISTER_TEST_SERVICE") == "1")
            {
                // Read only: do not register real accounts or send messages on the active service.
                await core.ExecuteScriptAsync(@"(async () => {
                    const build = await (await fetch('./build.json')).json();
                    const service = build.origin || 'http://127.0.0.1:47831';
                    if (build.channel !== 'preview' && !service.startsWith('https://')) return;
                    const response = await fetch(service + '/api/ready', {credentials:'omit',redirect:'error'});
                    window.healthReady = response.ok && (await response.json()).ok;
                    const socket = new WebSocket(service.replace(/^http/,'ws') + '/ws');
                    socket.onopen = () => { window.socketReady = true; socket.close() };
                })()");
                await AssertScript(core, "window.healthReady === true && window.socketReady === true", "Configured service reachability");
                Console.WriteLine("Configured HTTP and WebSocket checks passed.");
            }

            var route = formType.GetMethod("TryOpenExternalLink", BindingFlags.Instance | BindingFlags.NonPublic);
            if (route == null) throw new Exception("External link handler not found");
            AssertAccepted(route, form, "https://example.org/chat?q=one", true);
            AssertAccepted(route, form, "http://example.org/resource", true);
            AssertRejected(route, form, "https://example.org/not-a-user-action", false);
            AssertRejected(route, form, "javascript:alert(1)", true);
            AssertRejected(route, form, "data:text/html,blocked", true);
            AssertRejected(route, form, "file:///C:/Windows/win.ini", true);
            AssertRejected(route, form, "mailto:person@example.org", true);
            AssertRejected(route, form, new UriBuilder("https://example.org/") { UserName = "blocked" }.Uri.AbsoluteUri, true);
            AssertRejected(route, form, "not an absolute URL", true);
            if (opened.Count != 2) throw new Exception("Rejected links reached the fake browser callback");

            await core.ExecuteScriptAsync("location.href='https://example.org/navigation-hijack'");
            await AssertScript(core, @"location.href === 'https://app.duckytwister.local/index.html?native=windows'", "Current page remains local");
            if (form.Visible || view.Visible || form.Handle != parentHandle || view.Handle != childHandle)
                throw new Exception("The test unexpectedly displayed or recreated the window");
            Console.WriteLine("Default entry, system-audio state, external link policy and current-page guard passed.");
        }
    }

    [DllImport("user32.dll")] private static extern int GetWindowLong(IntPtr hwnd, int index);
    [DllImport("user32.dll")] private static extern int GetDpiForWindow(IntPtr hwnd);

    private static async Task CheckChrome(Form form, CoreWebView2 core)
    {
        int style = GetWindowLong(form.Handle, -16);
        if ((style & 0x00C00000) != 0 || (style & 0x000F0000) != 0x000F0000 || form.FormBorderStyle != FormBorderStyle.None)
            throw new Exception("Expected no caption, with resize, system menu, maximize and minimize still enabled: " + style.ToString("X"));
        if (!core.Settings.IsNonClientRegionSupportEnabled || core.Settings.AreHostObjectsAllowed)
            throw new Exception("Unsafe or missing web window configuration");
        await AssertScript(core, @"document.querySelectorAll('.window-controls button').length === 3 &&
            document.querySelectorAll('.window-edge').length === 8 &&
            document.documentElement.dataset.mode === 'login' &&
            !document.querySelector('input[type=url],.address') &&
            !!document.querySelector('.auth-remember input')", "Integrated caption and private session option");
        await core.ExecuteScriptAsync(@"chrome.webview.addEventListener('message', e => {window.frameState = e.data});
             chrome.webview.postMessage('ducky:window:state')");
        await AssertScript(core, "window.frameState && frameState.type === 'ducky:window' && frameState.maximized === false && frameState.nativeDrag === true",
            "Window state handshake");
        await core.ExecuteScriptAsync(@"chrome.webview.postMessage({type:'ducky:window:close'});
             chrome.webview.postMessage('ducky:window:unrecognized');
             const frame = document.createElement('iframe');
             frame.srcdoc = ""<script>chrome.webview.postMessage('ducky:window:plaza')</script>"";
             document.body.append(frame)");
        await Task.Delay(250);
        AssertSize(form, 820, 512);
        var type = form.GetType();
        var urlCheck = type.GetMethod("IsAppUrl", BindingFlags.Static | BindingFlags.NonPublic);
        foreach (var url in new[] { "https://example.org/index.html?native=windows", "https://app.duckytwister.local/other" })
            if ((bool)urlCheck.Invoke(null, new object[] { url })) throw new Exception("Unexpected chrome origin");
        var fit = type.GetMethod("Fit", BindingFlags.Static | BindingFlags.NonPublic);
        var area = new Rectangle(-1920, -50, 1920, 1000);
        var actual = (Rectangle)fit.Invoke(null, new object[] { area, new Point(120, 300), new Size(1120, 744), 144 });
        if (actual.Width != 1680 || actual.Height != 1000 || !area.Contains(actual))
            throw new Exception("DPI or secondary work area clamp failed: " + actual);
        await SwitchMode(form, core, "register", 900, 680);
        await SwitchMode(form, core, "recover", 840, 568);
        await SwitchMode(form, core, "plaza", 1120, 744);
        await SwitchMode(form, core, "login", 820, 512);
        Console.WriteLine("Hidden frameless window, native drag setting, restricted top-level bridge, login/register/recover/plaza sizes and DPI work area passed.");
    }

    private static void AssertSize(Form form, int width, int height)
    {
        int dpi = GetDpiForWindow(form.Handle);
        var area = Screen.FromHandle(form.Handle).WorkingArea;
        var expected = new Size(Math.Min(area.Width, (width * dpi + 48) / 96), Math.Min(area.Height, (height * dpi + 48) / 96));
        if (form.Visible || form.ClientSize != expected)
            throw new Exception("Hidden window size " + form.ClientSize + " vs expected " + expected);
    }

    private static async Task SwitchMode(Form form, CoreWebView2 core, string mode, int width, int height)
    {
        await core.ExecuteScriptAsync("window.frameState = null; chrome.webview.postMessage('ducky:window:" + mode + "'); chrome.webview.postMessage('ducky:window:state')");
        await AssertScript(core, "window.frameState !== null", "Mode transition " + mode);
        AssertSize(form, width, height);
    }

    private static string[] CheckInstances(Assembly app, string root)
    {
        const BindingFlags member = BindingFlags.Instance | BindingFlags.NonPublic;
        var instance = app.GetType("DuckyTwister.Windows.Instance", true);
        var identity = instance.GetMethod("Id", BindingFlags.Static | BindingFlags.NonPublic);
        var profile = instance.GetMethod("Profile", BindingFlags.Static | BindingFlags.NonPublic);
        var local = Path.Combine(root, "test-home");
        var main = Path.Combine(local, "Programs", "DuckyTwisterPreview");
        var extra = Path.Combine(root, "另一个 测试目录");
        Directory.CreateDirectory(main);
        Directory.CreateDirectory(extra);
        Func<string, string> resolve = path => (string)profile.Invoke(null, new object[] { path, local });
        var portable = resolve(main);
        var portable2 = resolve(extra);
        foreach (var path in new[] { main, extra })
        {
            File.WriteAllText(Path.Combine(path, ".duckytwister-preview-install"), "com.duckytwister.chat.preview");
            File.WriteAllText(Path.Combine(path, ".duckytwister-files"), (string)identity.Invoke(null, new object[] { path }));
        }
        var original = resolve(main);
        var other = resolve(extra);
        if (original != Path.Combine(local, "DuckyTwister", "WebView2") ||
            new HashSet<string>(new[] { portable, portable2, original, other }, StringComparer.OrdinalIgnoreCase).Count != 4 ||
            other != resolve(extra.ToUpperInvariant() + Path.DirectorySeparatorChar))
            throw new Exception("Wrong default or independent profile identity");
        var gate = app.GetType("DuckyTwister.Windows.InstanceGate", true);
        var isOwner = gate.GetProperty("IsOwner", member);
        Func<string, IDisposable> open = path => (IDisposable)Activator.CreateInstance(gate, member, null, new object[] { path, true }, null);
        using (var first = open(main))
        using (var different = open(extra))
        using (var activated = new System.Threading.ManualResetEvent(false))
        {
            gate.GetMethod("Listen", member).Invoke(first, new object[] { (Action)(() => activated.Set()) });
            using (var repeat = open(main.ToUpperInvariant()))
            {
                if (!(bool)isOwner.GetValue(first) || !(bool)isOwner.GetValue(different) ||
                    (bool)isOwner.GetValue(repeat) || !activated.WaitOne(3000))
                    throw new Exception("Same-directory activation or instance ownership failed");
            }
        }
        using (var first = open(main))
        using (var different = open(extra))
        using (var quit = new System.Threading.ManualResetEvent(false))
        using (var otherQuit = new System.Threading.ManualResetEvent(false))
        {
            var listen = gate.GetMethod("ListenForExit", member);
            var request = gate.GetMethod("RequestGracefulExit", member);
            listen.Invoke(first, new object[] { (Action)(() => quit.Set()) });
            listen.Invoke(different, new object[] { (Action)(() => otherQuit.Set()) });
            using (var setup = (IDisposable)Activator.CreateInstance(gate, member, null, new object[] { main, false }, null))
            {
                if ((bool)request.Invoke(setup, new object[] { (Func<bool>)(() => false) }) || quit.WaitOne(100))
                    throw new Exception("Declining the prompt must leave the instance running");
                if (!(bool)request.Invoke(setup, new object[] { (Func<bool>)(() => true) }) || !quit.WaitOne(3000) || otherQuit.WaitOne(100))
                    throw new Exception("Installer shutdown must target only its selected directory");
            }
        }
        Console.WriteLine("Default profile continuity, portable identity, repeat-launch activation and isolated graceful exit signals passed.");
        return new[] { original, other };
    }

    private static void AssertAccepted(MethodInfo route, Form form, string value, bool userInitiated)
    {
        if (!(bool)route.Invoke(form, new object[] { value, userInitiated }))
            throw new Exception("Expected external link to be accepted: " + value);
    }

    private static void AssertRejected(MethodInfo route, Form form, string value, bool userInitiated)
    {
        if ((bool)route.Invoke(form, new object[] { value, userInitiated }))
            throw new Exception("Expected external link to be rejected: " + value);
    }

    private static async Task AssertScript(CoreWebView2 core, string expression, string name)
    {
        for (int i = 0; i < 80; i++)
        {
            if (await core.ExecuteScriptAsync(expression) == "true") return;
            await Task.Delay(100);
        }
        var state = await core.ExecuteScriptAsync("[location.href, document.title, !!document.querySelector('.login'), !!document.querySelector('.shell')]");
        throw new Exception(name + " failed " + state);
    }
}
