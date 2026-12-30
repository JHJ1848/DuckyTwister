// Loads only the copied native assembly with an isolated WebView2 profile.
// Tests run off screen without moving the cursor or activating a desktop window.
using System;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Collections.Generic;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using System.Windows.Forms;
using System.Web.Script.Serialization;
using Microsoft.Web.WebView2.WinForms;
using Microsoft.Web.WebView2.Core;

static class BackgroundProbe {
    const BindingFlags Methods = BindingFlags.Instance | BindingFlags.NonPublic | BindingFlags.Public;
    [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr window, int index);
    [DllImport("user32.dll")] static extern int SetWindowLong(IntPtr window, int index, int value);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr window, int command);
    [StructLayout(LayoutKind.Sequential)] struct Memory {
        public uint cb, faults;
        public UIntPtr peakWorkingSet, workingSet, peakPaged, paged, peakNonPaged, nonPaged, pagefile, peakPagefile, privateBytes;
    }
    [DllImport("psapi.dll")] static extern bool GetProcessMemoryInfo(IntPtr process, ref Memory memory, uint size);
    static readonly JavaScriptSerializer json = new JavaScriptSerializer();
    static void Output(object value) { Console.WriteLine(json.Serialize(value)); }
    [STAThread] static int Main() {
        Application.SetUnhandledExceptionMode(UnhandledExceptionMode.ThrowException);
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        Application.Idle += Run;
        Environment.ExitCode = 1;
        Application.Run();
        return Environment.ExitCode;
    }
    static async void Run(object sender, EventArgs args) {
        Application.Idle -= Run;
        try { await Probe(); Environment.ExitCode = 0; }
        catch(Exception ex) { Console.Error.WriteLine(ex.GetBaseException().Message); }
        finally { Application.ExitThread(); }
    }
    static async Task Until(CoreWebView2 web, string condition) {
        for(int i=0;i<140;i++) {
            if(await web.ExecuteScriptAsync(condition)=="true") return;
            await Task.Delay(75);
        }
        throw new Exception("Timed out waiting for " + condition);
    }
    static async Task Probe() {
        var home = AppDomain.CurrentDomain.BaseDirectory;
        var app = Assembly.LoadFrom(Path.Combine(home, "DuckyTwister.exe"));
        var type = app.GetType("DuckyTwister.Windows.DuckyTwisterForm", true);
        Action<Uri> deny = uri => { throw new InvalidOperationException(); };
        using(var form = (Form)Activator.CreateInstance(type, Methods, null, new object[]{deny}, null)) {
            var quiet = type.GetField("quietTest",Methods);
            if(type.GetField("trayVisible",Methods)!=null && (quiet==null || !(bool)quiet.GetValue(form)))
                throw new Exception("Silent test mode required.");
            // Never run the production Shown handler, which would choose an installed profile.
            var events = (EventHandlerList)typeof(Component).GetProperty("Events", Methods).GetValue(form, null);
            var shown = typeof(Form).GetFields(BindingFlags.NonPublic | BindingFlags.Static)
                .Single(f=>f.Name.Equals("EVENT_SHOWN", StringComparison.OrdinalIgnoreCase)).GetValue(null);
            if(events[shown] != null) events.RemoveHandler(shown,events[shown]);
            form.ShowInTaskbar = false;
            form.StartPosition = FormStartPosition.Manual;
            form.Opacity = 0;
            var hwnd = form.Handle;
            SetWindowLong(hwnd, -20, GetWindowLong(hwnd,-20) | 0x08000000 | 0x00000080);
            if ((GetWindowLong(hwnd,-20) & 0x08000000)==0) throw new Exception("No-activate window required");
            var view = (WebView2)form.Controls[0];
            var child = view.Handle;
            await (Task)type.GetMethod("LoadSiteAsync", Methods).Invoke(form,new object[]{Path.Combine(home,"private-profile")});
            var web = view.CoreWebView2;
            web.IsMuted=true;
            var noticeIds=new List<int>();
            bool readyToExit=false;
            web.WebMessageReceived += (s,e)=>{
                string msg=e.TryGetWebMessageAsString();
                if(msg!=null && msg.StartsWith("ducky:tray:")){
                    var eventData=json.Deserialize<Dictionary<string,object>>(msg.Substring("ducky:tray:".Length));
                    if((string)eventData["action"]=="readyToExit")readyToExit=true;
                    if((string)eventData["action"]=="notify")noticeIds.Add((int)eventData["id"]);
                }
            };
            web.PermissionRequested += (s,e)=>e.State=CoreWebView2PermissionState.Deny;
            web.Settings.AreDefaultScriptDialogsEnabled=false;
            await Until(web, "!!document.querySelector('.login')");
            var seed = Console.ReadLine();
            await web.AddScriptToExecuteOnDocumentCreatedAsync(@"
              window.wire={ready:0,packet:[],close:0,media:0};
              chrome.webview.addEventListener('message',({data})=>{
                if(data.type==='ducky:tray' && data.action==='state'){wire.nativeHidden=data.hidden;wire.focused=data.focused;}
              });
              const Socket=window.WebSocket;
              window.WebSocket=class extends Socket{
                constructor(url,...args){
                  if(new URL(url).hostname!=='127.0.0.1') throw Error('loopback only');
                  super(url,...args);
                  this.addEventListener('message',e=>{
                    const x=JSON.parse(e.data);
                    if(x.type==='ready') wire.ready++;
                    if(x.type==='message') wire.packet.push([x.message.id,Date.now()]);
                  });
                  this.addEventListener('close',()=>wire.close++);
                }
              };
              const originalFetch=window.fetch.bind(window);
              window.fetch=(url,...args)=>{
                if(/\/(image|voice|stickers\/\d+)(\?|$)/.test(url))wire.media++;
                return originalFetch(url,...args);
              };
            ");
            await web.ExecuteScriptAsync("localStorage.setItem('duckytwister:session',JSON.stringify("+seed+"));"+
                "for(const k of ['notifications','effects','mentions'])localStorage.setItem('duckytwister:'+k,'false')");
            web.Reload();
            await Until(web, "!!document.querySelector('.compose-row') && window.wire?.ready>0");
            form.Left = SystemInformation.VirtualScreen.Left - form.Width - 200;
            ShowWindow(hwnd, 4); // SW_SHOWNOACTIVATE
            var tray = type.GetField("trayVisible",Methods);
            var unread = type.GetField("unread",Methods);
            var online = type.GetField("online",Methods);
            var counters = new List<PerformanceCounter>();
            Output(new { version=web.Environment.BrowserVersionString, nativeTray=tray!=null });
            for(;;) {
                string cmd=await Task.Run(()=>Console.ReadLine());
                if(cmd==null || cmd=="quit") {
                    var quit=type.GetMethod("RequestExit",Methods);
                    if(quit!=null) {
                      quit.Invoke(form,null);
                      for(int i=0;i<60 && !form.IsDisposed;i++)await Task.Delay(50);
                    }
                    else form.Dispose();
                    Output(new{disposed=form.IsDisposed,readyToExit});
                    break;
                }
                if(cmd=="gpuStart" || cmd=="gpuEnd"){
                    try {
                        if(cmd=="gpuStart"){
                            var pids=web.Environment.GetProcessInfos().Select(p=>"pid_"+p.ProcessId+"_").ToList();
                            pids.Add("pid_"+Process.GetCurrentProcess().Id+"_");
                            var category=new PerformanceCounterCategory("GPU Engine");
                            foreach(var name in category.GetInstanceNames().Where(n=>pids.Any(pid=>n.StartsWith(pid)))){
                                var counter=new PerformanceCounter("GPU Engine","Utilization Percentage",name,true);
                                counters.Add(counter);
                                counter.NextValue();
                            }
                            Output(new{matched=counters.Count});
                        }
                        else {
                            Output(new{matched=counters.Count,total=counters.Sum(c=>c.NextValue())});
                        }
                    } catch(Exception) {Output(new{matched=0});}
                    if(cmd=="gpuEnd"){
                        foreach(var c in counters)c.Dispose();
                        counters.Clear();
                    }
                    continue;
                }
                if(cmd=="stats") {
                    var ids=web.Environment.GetProcessInfos().Select(p=>p.ProcessId).Append(Process.GetCurrentProcess().Id).Distinct().ToArray();
                    long cpu=0, rss=0, priv=0;
                    foreach(int pid in ids) try {
                        using(var process=Process.GetProcessById(pid)) {
                            cpu+=process.TotalProcessorTime.Ticks;
                            var m = new Memory { cb = (uint)Marshal.SizeOf(typeof(Memory)) };
                            if(!GetProcessMemoryInfo(process.Handle, ref m, m.cb)) throw new Exception("Cannot sample local fixture memory.");
                            rss+=(long)m.workingSet.ToUInt64();
                            priv+=(long)m.privateBytes.ToUInt64();
                        }
                    } catch(ArgumentException) {} catch(InvalidOperationException) {}
                    Output(new{ids,cpu=cpu/10000.0,rss,priv});
                    continue;
                }
                var watch=Stopwatch.StartNew();
                if(cmd=="testFocus"){
                    web.PostWebMessageAsJson(json.Serialize(new {type="ducky:tray",action="state",hidden=false,focused=true}));
                    await Until(web,"!wire.nativeHidden && wire.focused");
                }
                if(cmd=="dndOn" || cmd=="dndOff"){
                    type.GetMethod("MenuAction",Methods).Invoke(form,new object[]{"dnd",cmd=="dndOn",0L});
                }
                if(cmd=="min") ShowWindow(hwnd,7); // SW_SHOWMINNOACTIVE
                if(cmd=="close")form.Close();
                double nativeMs = 0;
                if(cmd=="restore"){
                    type.GetMethod("RestoreWindow",Methods).Invoke(form,null);
                    nativeMs=watch.Elapsed.TotalMilliseconds;
                    for(int n=0;n<60;n++){
                        if(await web.ExecuteScriptAsync("!document.hidden && !wire.nativeHidden && !!document.querySelector('.compose-row')")=="true")break;
                        if(n==59){
                            Console.Error.WriteLine("Restore failed "+form.Visible+" "+form.WindowState+" "+await web.ExecuteScriptAsync("({hidden:document.hidden,wire,room:!!document.querySelector('.compose-row')})"));
                            throw new Exception("restore timeout");
                        }
                        await Task.Delay(30);
                    }
                }
                var ms=watch.Elapsed.TotalMilliseconds;
                var state=await web.ExecuteScriptAsync(@"({hidden:document.hidden,wire,
                    dom:[...document.querySelectorAll('.messages [data-message]')].map(n=>+n.dataset.message),
                    animations:document.getAnimations().filter(a=>a.playState==='running').length})");
                Output(new{ms,nativeMs,noticeIds,unread=unread==null?null:unread.GetValue(form),onlineBridge=online==null?null:online.GetValue(form),visible=form.Visible,window=form.WindowState.ToString(),tray=tray!=null&&(bool)tray.GetValue(form),page=json.DeserializeObject(state)});
            }
        }
    }
}
