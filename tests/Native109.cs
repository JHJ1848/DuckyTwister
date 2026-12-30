using System;
using System.IO;
using System.Windows.Forms;
using System.Threading.Tasks;
using System.Reflection;
using System.Collections.Generic;
using System.Text;
using System.Diagnostics;
using System.Web.Script.Serialization;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

// Only runs in an NSIS /TEST installation with a new, isolated WebView2 profile.
internal static class Native109
{
    const BindingFlags I=BindingFlags.Instance|BindingFlags.NonPublic;
    const BindingFlags S=BindingFlags.Static|BindingFlags.NonPublic;
    static readonly JavaScriptSerializer Json=new JavaScriptSerializer();
    static readonly string Bin=AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\');
    static readonly string Home=Directory.GetParent(Bin).FullName;
    static readonly string Owner=new string('a',64);
    static readonly string StateKey=new string('0',64);
    static readonly string Saved=Json.Serialize(new[] {
        new[]{"fixture:draft:1","{\"roomId\":1,\"text\":\"local only\"}"},
        new[]{"fixture:outbox:1","[{\"clientId\":\"12000000-0000-4000-8000-000000000001\",\"at\":1,\"text\":\"synthetic\"}]"}
    });
    static readonly Assembly App=Assembly.LoadFrom(Path.Combine(Bin,"DuckyTwister.exe"));
    static readonly Type Window=App.GetType("DuckyTwister.Windows.DuckyTwisterForm",true);
    static readonly Type Vault=App.GetType("DuckyTwister.Windows.LocalVault",true);
    static readonly Type Files=App.GetType("DuckyTwister.Windows.VaultFiles",true);
    static readonly Type Gate=App.GetType("DuckyTwister.Windows.InstanceGate",true);
    static int result=1,build;
    static bool initial;
    static object New(Type type,params object[] args) {return Activator.CreateInstance(type,I|BindingFlags.Public,null,args,null);}
    static void Test(bool ok,string label) {if(!ok) throw new Exception(label);}
    static async Task Expect(CoreWebView2 web,string js,string label)
    {
        for(int i=0;i<140;i++){
            if(await web.ExecuteScriptAsync(js)=="true")return;
            await Task.Delay(50);
        }
        Console.Error.WriteLine(await web.ExecuteScriptAsync("JSON.stringify({hidden:document.hidden,gate:!!document.querySelector('.compatibility-info'),login:!!document.querySelector('.login'),state:document.querySelector('.update-state')?.textContent?.slice(0,40)})"));
        throw new Exception(label);
    }

    static void Fixture()
    {
        var vault=New(Vault,Path.Combine(Home,"store"),Owner);
        var dir=Path.Combine(Home,"chosen");
        var metadata=new Dictionary<string,object>{{"category","chats"},{"key",StateKey},{"tag","state-v1"},{"mime","application/json"}};
        var data=Encoding.UTF8.GetBytes(Saved);
        var files=New(Files);
        var execute=Files.GetMethod("Execute",I);
        if(initial){
            Directory.CreateDirectory(dir);
            metadata["tx"]=Guid.NewGuid().ToString();
            metadata["offset"]=0;
            metadata["size"]=data.Length;
            metadata["chunk"]=Convert.ToBase64String(data);
            var root=Vault.GetProperty("Root",I).GetValue(vault,null);
            execute.Invoke(files,new object[]{root,Owner,"put",metadata});
            Action<string,long,long> notify=(stage,n,total)=>{};
            Vault.GetMethod("Migrate",I).Invoke(vault,new object[]{dir,notify});
        }
        var active=(string)Vault.GetProperty("Root",I).GetValue(vault,null);
        Test(Path.GetDirectoryName(active)==dir,"custom storage lost");
        var state=(byte[])execute.Invoke(files,new object[]{active,Owner,"get",metadata});
        Test(Encoding.UTF8.GetString(state)==Saved,"draft or queued item changed");
        var pointer=Path.Combine(Home,"expected-root");
        if(initial)File.WriteAllText(pointer,active);
        else Test(File.ReadAllText(pointer)==active,"custom storage changed");
    }

    [STAThread]
    static int Main(string[] args)
    {
        Test(File.Exists(Path.Combine(Bin,".duckytwister-test-install")) && Path.GetFileName(Home).StartsWith("upgrade109-"),"unsafe test path");
        build=int.Parse(args[0]);initial=args[1]=="seed";
        Test(FileVersionInfo.GetVersionInfo(Path.Combine(Bin,"DuckyTwister.exe")).FileVersion=="0.6.0."+build,"file version");
        var meta=Json.Deserialize<Dictionary<string,object>>(File.ReadAllText(Path.Combine(Bin,"site","build.json")));
        Test((int)meta["build"]==build&&(string)meta["track"]=="beta","web version");
        Fixture();
        Console.WriteLine("build "+build+": file/web version, custom directory, encrypted draft and one pending ID verified");
        Application.EnableVisualStyles();
        using(var gate=(IDisposable)New(Gate,Bin,false)){
            Test((bool)Gate.GetProperty("IsOwner",I).GetValue(gate,null),"instance conflict");
            Application.Idle+=Start;
            Application.Run();
        }
        return result;
    }

    static async void Start(object unused,EventArgs e)
    {
        Application.Idle-=Start;
        try{
            using(var form=(Form)New(Window,new Action<Uri>(u=>{}))){
                var view=(WebView2)form.Controls[0];
                var hwnd=form.Handle;
                var child=view.Handle;
                bool catalog=false, forced=false, requested=false;
                int sample=0;
                view.CoreWebView2InitializationCompleted+=(s,eventArgs)=>{
                    if(!eventArgs.IsSuccess)return;
                    var web=view.CoreWebView2;
                    web.AddWebResourceRequestedFilter("*",CoreWebView2WebResourceContext.All);
                    web.WebResourceRequested+=(sender,request)=>{
                        var uri=new Uri(request.Request.Uri);
                        if(uri.Host=="app.duckytwister.local")return;
                        var status=503;
                        var response="{}";
                        if(uri.AbsolutePath.EndsWith("/api/health")) {status=200;response="{\"ok\":true}";}
                        if(uri.AbsolutePath.EndsWith("/api/compatibility")){
                            response=File.ReadAllText(Path.Combine(Home,"compatible.json"));
                            if(forced) {
                                var update=Json.Deserialize<Dictionary<string,object>>(File.ReadAllText(Path.Combine(Home,"catalog.json")));
                                var target=(Dictionary<string,object>)update["update"];
                                target["build"]=110;
                                response=Json.Serialize(new {status="required",reason="minimum",platform="windows",arch="x64",
                                    track="beta",build=109,protocol=5,minBuild=110,protocolMin=1,protocolMax=5,update=target});
                            }
                            status=200;
                        }
                        if(uri.AbsolutePath.EndsWith("/api/updates/windows")){
                            catalog=uri.Query.Contains("build="+build)&&uri.Query.Contains("track=beta")&&uri.Query.Contains("version=0.6.0");
                            response=File.ReadAllText(Path.Combine(Home,"catalog.json"));status=200;
                            switch(sample){
                                case 0: response=Json.Serialize(new {status="current",update=(object)null}); break;
                                case 1: response=Json.Serialize(new {update=(object)null}); break;
                                case 2: response=Json.Serialize(new {status="empty",update=(object)null}); break;
                                case 3: response=response.Replace("beta","stable"); break;
                                case 4: response=Json.Serialize(new {code="UPDATE_MISSING"});status=404;break;
                                case 5: status=503;response="{}";break;
                            }
                        }
                        request.Response=web.Environment.CreateWebResourceResponse(new MemoryStream(Encoding.UTF8.GetBytes(response)),status,
                            status==200?"OK":"Unavailable","Access-Control-Allow-Origin: *\r\nCache-Control: no-store\r\nContent-Type: application/json");
                    };
                    web.PermissionRequested+=(sender,p)=>p.State=CoreWebView2PermissionState.Deny;
                };
                var init=Window.GetMethod("LoadSiteAsync",I);
                await (Task)init.Invoke(form,new object[]{Path.Combine(Home,"profile")});
                var core=view.CoreWebView2;
                await Expect(core,"!!document.querySelector('.login')","no login screen");
                if(initial){
                    await core.ExecuteScriptAsync("document.querySelector('.wordmark button').click()");
                    string[] labels={"已是最新版本","当前渠道暂无已发布版本","更新清单或安装包异常","更新服务不可用"};
                    foreach(var label in new[]{labels[0],"更新服务仍使用旧协议",labels[1],labels[2],labels[2],labels[3]}){
                        await Expect(core,"!!document.querySelector('.update-state') && document.querySelector('.update-state').textContent.includes('"+label+"')","missing status "+sample);
                        sample++;
                        await core.ExecuteScriptAsync("document.querySelector('.update-panel .secondary').click()");
                        await Task.Delay(200);
                    }
                    Console.WriteLine("same build, legacy, empty, wrong track, missing package and unavailable states passed");
                    await Expect(core,"!!document.querySelector('.update-release') && document.querySelector('.update-release').textContent.includes('#'+(1+"+build+"))","update not discovered");
                    Test(catalog,"missing version or channel");
                    await core.ExecuteScriptAsync("window.probeStatus='';addEventListener('ducky-update',e=>probeStatus=e.detail.status)");
                    var command=new Dictionary<string,object>{{"action","download"}};
                    Test(Window.GetMethod("TrustedSigner",S).Invoke(null,new object[]{Path.Combine(Bin,"DuckyTwister.exe")})==null,"unexpected current signature");
                    var download=(Task)Window.GetMethod("DownloadUpgrade",I).Invoke(form,new object[]{command});
                    await download;
                    await Expect(core,"window.probeStatus==='unsigned'","unsigned host not rejected");
                    Console.WriteLine("beta discovery passed; unsigned host blocked before installation");
                    File.WriteAllText(Path.Combine(Home,"active"),"ready");
                    for(int i=0;i<600&&!File.Exists(Path.Combine(Home,"finish"));i++)await Task.Delay(50);
                    Test(File.Exists(Path.Combine(Home,"finish")),"gate wait timeout");
                }
                if(build>=109){
                    typeof(Control).GetMethod("SetState",I).Invoke(form,new object[]{2,true});
                    forced=true;
                    core.WebMessageReceived+=(sender,message)=>{
                        var text=message.TryGetWebMessageAsString();
                        if(text!=null&&text.StartsWith("ducky:update:")&&text.Contains("\"action\":\"download\"")&&
                           text.Contains("\"build\":110")&&text.Contains("\"track\":\"beta\""))requested=true;
                    };
                    core.Reload(); // The test HWND stays invisible, so foreground events are intentionally ignored.
                    await Expect(core,"!!document.querySelector('.compatibility-info') && !!document.querySelector('.update-panel button.primary') && !document.querySelector('.update-later')","forced update page unavailable");
                    await core.ExecuteScriptAsync("document.querySelector('.update-panel button.primary').click()");
                    for(int i=0;i<50&&!requested;i++)await Task.Delay(50);
                    Test(requested,"no native upgrade bridge message");
                    await ((Task)Window.GetMethod("DownloadUpgrade",I).Invoke(form,new object[]{new Dictionary<string,object>()}));
                    await Expect(core,"document.querySelector('.update-panel .update-state')?.textContent.includes('未签名') && !document.querySelector('.update-panel a.primary')","unsigned rejection");
                    Console.WriteLine("synthetic policy 110 offered update, dispatched bridge message and rejected the unsigned host");
                    await core.ExecuteScriptAsync("document.querySelector('.compatibility-actions .text-btn').click()");
                    for(int i=0;i<100&&!form.IsDisposed;i++)await Task.Delay(50);
                    Test(form.IsDisposed,"upgrade exit did not close form");
                    Console.WriteLine("exitUpgrade closed the instance instead of hiding it");
                }
            }
            result=0;
        }
        catch(Exception error){Console.Error.WriteLine(error.GetType().Name+" "+error.Message);}
        finally{Application.ExitThread();}
    }
}
