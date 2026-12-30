using System.Globalization;

namespace DuckyTwister.Windows;

internal static class DesktopText
{
    internal static string Language(string? value)
    {
        var tag = (value ?? CultureInfo.CurrentUICulture.Name).Replace('_', '-').ToLowerInvariant();
        if (tag.StartsWith("zh")) return tag.Contains("hant") || tag.Contains("tw") || tag.Contains("hk") || tag.Contains("mo") ? "zh-TW" : "zh-CN";
        if (tag.StartsWith("ko")) return "ko";
        if (tag.StartsWith("ja")) return "ja";
        return "en";
    }

    internal static string Brand(string? value = null) => Language(value) switch
    {
        "zh-CN" => "太鸟转转转", "zh-TW" => "太鳥轉轉轉", _ => "Ducky Twister"
    };

    internal static string[] Words(string language) => language switch
    {
        "zh-CN" => new[] { "在线", "离线", "打开主窗口", "消息通知", "免打扰模式", "设置", "退出登录", "退出应用", "未读", "收到新消息", "隐藏到托盘并继续接收消息？\n选“否”将退出应用。", "无法保存设置", "无法注册 Ctrl+Alt+D，快捷键可能已被占用。", "此目录的程序仍在运行。是否保存草稿并正常退出该实例？其他目录不受影响。", "启动失败", "无法加载应用，请检查 WebView2 Runtime 和安装目录。", "网页进程异常，请重新启动" },
        "zh-TW" => new[] { "線上", "離線", "開啟主視窗", "訊息通知", "勿擾模式", "設定", "登出", "結束應用程式", "未讀", "收到新訊息", "隱藏至系統匣並繼續接收訊息？\n選「否」將結束應用程式。", "無法儲存設定", "無法註冊 Ctrl+Alt+D，快捷鍵可能已被占用。", "此目錄的程式仍在執行。要儲存草稿並結束此執行個體嗎？其他目錄不受影響。", "啟動失敗", "無法載入應用程式，請檢查 WebView2 Runtime 和安裝目錄。", "網頁程序異常，請重新啟動" },
        "ja" => new[] { "オンライン", "オフライン", "メイン画面を開く", "メッセージ通知", "通知を一時停止", "設定", "ログアウト", "アプリを終了", "未読", "新着メッセージ", "トレイに格納してメッセージを受信しますか？\n「いいえ」を選ぶと終了します。", "設定を保存できません", "Ctrl+Alt+D を登録できません。", "このフォルダーのアプリは実行中です。下書きを保存してこのアプリだけを終了しますか？", "起動エラー", "WebView2 Runtime とインストール先を確認してください。", "ページエラー。再起動してください" },
        "ko" => new[] { "온라인", "오프라인", "기본 창 열기", "메시지 알림", "방해 금지", "설정", "로그아웃", "앱 종료", "읽지 않음", "새 메시지가 있습니다", "트레이에 숨기고 계속 메시지를 받을까요?\n아니요를 선택하면 앱이 종료됩니다.", "설정을 저장할 수 없습니다", "Ctrl+Alt+D를 등록할 수 없습니다.", "이 폴더의 앱이 실행 중입니다. 초안을 저장하고 이 앱만 종료할까요?", "시작 실패", "WebView2 Runtime과 설치 폴더를 확인하세요.", "페이지 오류가 발생했습니다. 다시 시작하세요" },
        _ => new[] { "Online", "Offline", "Open main window", "Message notifications", "Do not disturb", "Settings", "Sign out", "Quit", "Unread", "New message", "Keep receiving messages in the system tray?\nChoose No to quit.", "Could not save settings", "Ctrl+Alt+D is unavailable.", "This copy is running. Save drafts and quit just this instance? Other installations will stay open.", "Startup failed", "Check WebView2 Runtime and the installation folder.", "Web process failed. Please restart." }
    };
}
