namespace DuckyTwister.Windows;

// Keep the specific native error for Simplified Chinese and a localized recovery action for every setup code.
internal static class SetupMessages
{
    internal static string Describe(int code, string? detail = null)
    {
        var language = DesktopText.Language(null);
        if (language == "zh-CN" && !string.IsNullOrWhiteSpace(detail) && code != 32) return detail!;
        var items = language switch
        {
            "zh-CN" => new[]
            {
                "请检查安装目录、写入权限和磁盘空间。",
                "安装信息或文件校验失败。请保留现有目录，并核对安装包。",
                "目标实例或文件仍在使用。保存草稿，在该实例的托盘菜单中选择“退出应用”，再单击“重试”。其他目录的实例可继续使用。",
                "目录存在链接，请改用普通本地目录。",
                "磁盘空间不足，请释放空间后重试。",
                "部分快捷方式无法创建，可从安装目录启动应用。",
                "部分快捷方式无法清理，请手动检查桌面和开始菜单。"
            },
            "zh-TW" => new[]
            {
                "請檢查安裝目錄、寫入權限和磁碟空間。",
                "安裝資訊或檔案驗證失敗。請保留現有資料夾並檢查安裝包。",
                "目標程式或檔案仍在使用。請儲存草稿，從系統匣結束該程式後再重試。其他目錄不受影響。",
                "目錄包含連結，請改用一般本機資料夾。",
                "磁碟空間不足，請釋放空間後重試。",
                "無法建立部分快捷方式。可從安裝資料夾啟動應用程式。",
                "無法移除部分快捷方式。請檢查桌面及開始功能表。"
            },
            "ja" => new[]
            {
                "インストール先、書き込み権限、ディスクの空き容量を確認してください。",
                "インストール情報またはファイルの検証に失敗しました。既存のフォルダーは削除せず、パッケージを確認してください。",
                "ファイルが使用中です。下書きを保存し、対象のアプリだけをトレイから終了して再試行してください。",
                "リンクを含まないローカルフォルダーを選んでください。",
                "ディスクに空き容量を確保して再試行してください。",
                "一部のショートカットを作成できません。インストール先から起動してください。",
                "一部のショートカットを削除できません。デスクトップとスタートメニューを確認してください。"
            },
            "ko" => new[]
            {
                "설치 폴더, 쓰기 권한 및 디스크 여유 공간을 확인하세요.",
                "설치 정보 또는 파일 검증에 실패했습니다. 기존 폴더를 그대로 두고 설치 파일을 확인하세요.",
                "파일이 사용 중입니다. 초안을 저장하고 트레이에서 해당 앱만 종료한 후 다시 시도하세요.",
                "링크가 포함되지 않은 로컬 폴더를 선택하세요.",
                "디스크 공간을 확보하고 다시 시도하세요.",
                "일부 바로 가기를 만들 수 없습니다. 설치 폴더에서 실행하세요.",
                "일부 바로 가기를 삭제할 수 없습니다. 바탕 화면과 시작 메뉴를 확인하세요."
            },
            _ => new[]
            {
                "Check the installation folder, write access and available disk space.",
                "Installation records or files failed verification. Keep the existing folder and check the package.",
                "The application or a file is in use. Save drafts, quit this copy from the system tray and retry. Other installations can stay open.",
                "Choose a local folder without symbolic links or junctions.",
                "Free up disk space and try again.",
                "Some shortcuts could not be created. Open the app from its installation folder.",
                "Some shortcuts could not be removed. Check the desktop and Start menu."
            }
        };
        return items[code is >= 30 and <= 36 ? code - 30 : 0];
    }
}
