"""Render user guides from the same dataset as the in-app help, with local screenshots."""
from base64 import b64encode
from pathlib import Path
from html import escape
from json import loads
from datetime import datetime
import re
import sys
root = Path(__file__).resolve().parents[1]
out = root / 'artifacts'
review = out / 'review'
docs = root / 'docs'
book = loads((root/'web/manual.json').read_text(encoding='utf8'))
release = loads((root/'release.json').read_text(encoding='utf8'))
if '--transition' in sys.argv:
    out=out/f"transition-{release['build']}"
    out.mkdir(exist_ok=True)
assert len(book)==12
name='太鸟转转转用户功能手册'
stamp=f"Ducky Twister　{release['version']} {release['track'].title()}　·　Build {release['build']}"
intro='Windows x64 需 WebView2，Android 8 或以上。请从官方发布页下载，在原目录覆盖更新，无需先卸载。Windows 安装包通过项目签名清单与摘要校验，未使用 Windows 发布者证书。iOS 仅提供工程。'
shots={1:('manual-06/01-add.png','桌面 · 申请好友'),2:('guide06/02-mobile.png','手机视口 · 联系人引导'),3:('drag-06/draft.png','桌面 · 附件待发送'),4:('manual-06/08-playback.png','手机视口 · 收听语音'),5:('manual-06/04-desktop-chat.png','桌面 · 双人私聊'),6:('social-06/06-group.png','私有群 · 群聊界面'),9:('social-06/07-confirm-share.png','桌面 · 核对接收人'),10:('performance-06/final-mobile-typing-names.png','手机视口 · 输入名单'),11:('manual-06/09-clear-confirm.png','桌面 · 清除本机记录'),12:('manual-06/06-denied.png','模拟权限拒绝')}
intro+=f' 在 Windows 托盘退出旧实例，安装器升级时选原目录。免安装版完整解压到新目录后打开 DuckyTwister.exe。在 Android 上核实来源后打开 APK，按系统提示覆盖安装。安装后进入设置中的版本与更新，确认构建 {release["build"]}。'
md=['# '+name,stamp,intro,'## 目录']
nav=[]
body=[]
for n,c in enumerate(book,1):
    title=f"{n:02}　{c['title']}"
    md.append(f'- [{title}](#section-{n})')
    nav.append(f'<a href="#section-{n}">{escape(title)}</a>')
for n,c in enumerate(book,1):
    title=f"{n:02}　{c['title']}"
    md.extend([f'<a id="section-{n}"></a>','## '+title])
    body.append(f'<section id="section-{n}"><h2>{escape(title)}</h2>')
    for i,e in enumerate(c['entries']):
        label=e['title'] if e['platform']=='全部' else e['title']+' · '+e['platform']
        md.extend(['### '+label,e['body']])
        body.append(f'<h3>{escape(label)}</h3><p>{escape(e["body"])}</p>')
        storage=e['title']=='将聊天数据迁移到另一块磁盘' and (review/'storage108/initial.png').is_file()
        if storage or (i==0 and n in shots):
            file,description=('storage108/initial.png','Windows · 存储与数据，示例路径和用量') if storage else shots[n]
            p=review/file
            when=datetime.fromtimestamp(p.stat().st_mtime).date()
            caption=f"{description} · {when} · Chromium 隔离环境，手机视口为模拟"
            raw=b64encode(p.read_bytes()).decode('ascii')
            md.extend([f'![{description}](../artifacts/review/{file})',caption])
            body.append(f'<figure><img loading="lazy" alt="{description}" src="data:image/png;base64,{raw}"><figcaption>{caption}</figcaption></figure>')
    body.append('<a href="#top">返回目录 ↑</a></section>')
(docs/(name+'.md')).write_text('\n\n'.join(md)+'\n',encoding='utf8')
style="""*{box-sizing:border-box}html{color-scheme:light dark;scroll-padding-top:2rem}body{margin:0 auto;max-width:960px;padding:5vw;font:16px/1.85 system-ui,"Microsoft YaHei",sans-serif;overflow-wrap:anywhere}a{color:inherit;text-underline-offset:.25em}nav{display:grid;grid-template-columns:repeat(auto-fit,minmax(235px,1fr));gap:.6rem}nav a{padding:12px 16px;border-radius:15px;border:1px solid #8885;text-decoration:none}nav a:hover{background:#8882}h1{font-size:clamp(26px,5vw,44px);line-height:1.3;letter-spacing:-.04em}h2{margin-top:3em;border-top:1px solid #8885;padding-top:1.4em}h3{margin:2em 0 .4em;font-size:19px}p{white-space:pre-line;margin-top:.3em}figure{margin:2rem 0;text-align:center}img{max-height:560px;max-width:100%;border:1px solid #8883;border-radius:16px}figcaption,small{opacity:.74;font-size:13px}@media print{section{break-before:page}figure,h3{break-inside:avoid}}"""
(out/(name+'.html')).write_text('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>'+name+'</title><style>'+style+'</style><body id="top"><small>'+stamp+'</small><h1>'+name+'</h1><p>'+intro+'</p><nav>'+''.join(nav)+'</nav>'+''.join(body)+'</body></html>',encoding='utf8')
rules=(root/'server/lifecycle.js').read_text(encoding='utf8').split('const draft = {',1)[1].split('function settings',1)[0]
policy=['# 服务协议、隐私与存储说明草案','正式发布前须核实主体、联系方式、地区、服务商和备份期限。实际生效摘要及期限以注册界面和个人确认记录为准。此处为候选正文，未声明正式生效。']
for key,title in [('service','用户服务协议'),('privacy','隐私政策'),('storage','数据存储与清理说明')]:
    lines=re.findall(r"'([^'\n]+)'",rules.split(key+': [',1)[1].split(']',1)[0])
    assert len(lines)>=3
    policy.extend(['## '+title,*lines])
(docs/'协议与存储说明草案.md').write_text('\n\n'.join(policy)+'\n',encoding='utf8')
print(len(book),'chapters',sum(len(c['entries']) for c in book),'entries',len(shots),'screenshots')
