// Compile this test next to a fresh extraction of the portable app.
// It loads the delivered DuckyTwister.exe, never calls Show(), and never uses a real user profile.
using System;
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
            var test = Check();
            if (await Task.WhenAny(test, Task.Delay(20000)) != test)
                throw new TimeoutException("No response from test WebView2.");
            await test;
            Environment.ExitCode = 0;
        }
        catch (Exception e) { Console.Error.WriteLine(e); }
        finally { Application.ExitThread(); }
    }

    private static async Task Check()
    {
        var root = AppDomain.CurrentDomain.BaseDirectory;
        var type = Assembly.LoadFrom(Path.Combine(root, "DuckyTwister.exe")).GetType("DuckyTwister.Windows.DuckyTwisterForm", true);
        using (var form = (Form)Activator.CreateInstance(type, true))
        {
            var view = (WebView2)form.Controls[0];
            var parentHandle = form.Handle;
            var childHandle = view.Handle;
            if (form.Visible || view.Visible) throw new Exception("Expected a non-visible control tree");
            var init = type.GetMethod("LoadSiteAsync", BindingFlags.Instance | BindingFlags.NonPublic);
            await (Task)init.Invoke(form, new object[] { Path.Combine(root, "temporary-profile") });
            var core = view.CoreWebView2;
            core.PermissionRequested += (s, e) => e.State = CoreWebView2PermissionState.Deny;
            core.Settings.AreDefaultScriptDialogsEnabled = false;
            Console.WriteLine("Microsoft Edge WebView2 {0}", core.Environment.BrowserVersionString);
            await AssertScript(core, @"location.href === 'https://app.duckytwister.local/index.html?native=windows'
                && !!document.querySelector('.shell textarea')
                && document.querySelectorAll('.room').length === 8
                && document.querySelectorAll('.bubble').length >= 4
                && Array.from(document.images).every(i => i.complete && i.naturalWidth > 0)", "Bundled room and images");
            await core.ExecuteScriptAsync(@"window.duckytwisterCheck='pending';
                fetch('http://127.0.0.1:47831/api/health',{credentials:'omit',redirect:'error'})
                .then(r => r.json()).then(r => {
                  if (!r.ok) throw new Error('unhealthy service');
                  const s=new WebSocket('ws://127.0.0.1:47831/ws');
                  s.onopen=()=>{window.duckytwisterCheck='ready';s.close()};
                  s.onerror=()=>window.duckytwisterCheck='socket failed';
                }).catch(e=>window.duckytwisterCheck=String(e))");
            await AssertScript(core, "window.duckytwisterCheck === 'ready'", "HTTP and WebSocket loopback");
            if (form.Visible || view.Visible) throw new Exception("Unexpectedly visible test window");
            Console.WriteLine("DuckyTwister.exe native preview, room list, photo, input and service connection passed.");
        }
    }

    private static async Task AssertScript(CoreWebView2 core, string expression, string name)
    {
        for (int i = 0; i < 60; i++)
        {
            if (await core.ExecuteScriptAsync(expression) == "true") return;
            await Task.Delay(120);
        }
        var state = await core.ExecuteScriptAsync(@"[location.href, document.title, document.querySelectorAll('.room').length,
            document.querySelectorAll('.bubble').length, document.images.length, window.duckytwisterCheck, innerWidth, innerHeight]");
        throw new Exception(name + " failed " + state);
    }
}
