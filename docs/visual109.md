# Ducky Twister · 109 搜索焦点与玻璃审样

[离线总览](../artifacts/review/v4-glass/index.html) · [交互样稿](../artifacts/review/v4-glass/Ducky-Glass.html) · [深浅焦点对照](../artifacts/review/v4-glass/focus/compare.png)

搜索焦点已在开发代码修复。三套材质只在独立 HTML 中演示，未改客户端主题。以下为隔离环境的自动化浏览器记录，未替换已安装客户端，未触及线上服务或发布策略。

## T31 · 直角内框

隔离服务分别加载 108 旧构建和 109 独立构建，使用相同的 1080 × 760 视口。复现时搜索消息和我的收藏的外框圆角均为 11px。自动聚焦后，内部文本框同时命中 `.shell :is(.search-box, .field, .governance-confirm) :is(input, select):focus-visible`，深色绘出 2px 的 RGB(240, 240, 240) 直角线，浅色绘出 2px 的 RGB(36, 36, 36) 直角线。鼠标点入也可能命中 `:focus-visible`。

- 在共享 `SearchField` 的文本框上局部移除独立描边、背景、边框和投影。自动聚焦或鼠标点入只提亮圆角边框，Tab 进入显示 2px 圆角主题色轮廓，高对比度跟随系统 Highlight。
- 预留清空键位置，清空后恢复焦点且不滚动。输入法合成期间不通过 Escape 清空正在编辑的文字。保留日期、独立表单和清空按钮自身的键盘焦点。
- 消息搜索和收藏分别按 379 × 72、478 × 72 原像素截取对照，三列依次是修复前自动聚焦、修复后自动聚焦、修复后键盘进入。另检查会话、好友、群聊和资源发送人筛选的搜索框，均无内部描边。

![深浅主题搜索与收藏焦点对照](../artifacts/review/v4-glass/focus/compare.png)

## T32 · 输入与可访问性

[旧版计算样式](../artifacts/review/v4-glass/focus/before.json) · [新版计算样式与布局](../artifacts/review/v4-glass/focus/after.json)

Chromium 使用深浅各 1×、浅色 1.25×、深色 1.5×、深色强制色 1×，每组各测搜索消息和我的收藏。10 组内框描边宽度均为零，自动聚焦、点击、Tab、中文合成、上屏和清空期间输入框与容器位置、尺寸一致。清空按钮可键盘聚焦，日期选择器也保留独立轮廓。

缩放使用浏览器设备像素比，高对比度用 forced-colors 模拟。通过 CDP 合成、提交“周末”，未实际打开 Windows 输入法候选窗，也未在真实系统 DPI 切换后检查候选窗位置。

## T27 · 三种材质离线审样

打开 [Ducky-Glass.html](../artifacts/review/v4-glass/Ducky-Glass.html) 可直接切换冰川蓝、暮色紫、海松绿，比较深浅主题，拖动透明度，切换聊天、资源和更新视图。原稿的三种材质方向与黑白图标保留。透明度从 0% 不透明至 100% 最通透，默认 50%，保留文字与图标的不透明度。禁用模糊可单独试用。

[全套 54 张对照](../artifacts/review/v4-glass/index.html#A) 覆盖三材质 × 两主题 × 三场景 × 三档透明度。每次截图均校验预览区尺寸相同，视口 1290 × 850。另附 [375px 窄屏](../artifacts/review/v4-glass/mobile.png) 和 [高对比度](../artifacts/review/v4-glass/forced-colors.png)。

自动化完成保存 B 浅色 100% 禁用模糊、刷新恢复、恢复默认、取消回到上次保存值及重新保存默认值。测试期间未产生 HTTP 请求或页面异常。持久化仅验证浏览器本地存储与页面重载，未验证 Windows 应用重启。

宿主核查见 `clients/windows/Program.cs` 的不透明窗体底色和 `view.DefaultBackgroundColor = BackColor`，以及 `clients/windows/WindowChrome.cs` 的窗口圆角设置。当前样稿只透出应用内部背景，未接入桌面合成透景。

### 滚动采样

[原始数据](../artifacts/review/v4-glass/performance.json) 来自无头 Chromium 148.0.7778.96 深色聊天样稿。同一列表预热 10 帧，按每帧 22px 滚动，每种组合记录 60 个 requestAnimationFrame 间隔。下表每格为平均刷新频率 Hz 和 P95 帧间隔 ms。

| 材质 | 0% | 50% | 100% | 50% 禁用模糊 |
| --- | --- | --- | --- | --- |
| A 冰川蓝 | 60 / 16.8 | 57.1 / 16.8 | 56.2 / 33.3 | 60 / 16.7 |
| B 暮色紫 | 52.2 / 33.3 | 45 / 33.4 | 56.2 / 33.3 | 60 / 16.7 |
| C 海松绿 | 60 / 16.8 | 60 / 16.8 | 60 / 16.7 | 60 / 16.7 |

此次 B 在 50% 开启模糊时有 18 帧超过 25ms。三种材质关闭模糊后均无超出 25ms 的帧，可优先体验这个选项。短采样受宿主负载影响，未覆盖低配实体机或实装 WebView2，不据此判断正式客户端性能。
