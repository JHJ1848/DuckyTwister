const voice: Record<string, [string, string, string, string]> = {
  麦克风仅用于录制你主动发送的语音: [
    '麥克風僅用於錄製你主動傳送的語音',
    'The microphone is only used for voice messages you choose to record.',
    'マイクは自分で録音を開始した音声メッセージにのみ使用します。',
    '마이크는 직접 녹음을 시작한 음성 메시지에만 사용됩니다.',
  ],
  '已授权，请重新按住说话': [
    '已授權，請重新按住說話',
    'Access granted. Hold again to record.',
    '許可されました。もう一度長押ししてください。',
    '권한이 허용되었습니다. 다시 길게 눌러 말하세요.',
  ],
  开始录音: ['開始錄音', 'Start recording', '録音を開始', '녹음 시작'],
  点按录音: ['點按錄音', 'Tap to record', 'タップで録音', '탭하여 녹음'],
  重试录音: ['重試錄音', 'Retry recording', '録音を再試行', '녹음 다시 시도'],
  打开设置: ['開啟設定', 'Open settings', '設定を開く', '설정 열기'],
  还剩: ['還剩', 'Left', '残り', '남은 시간'],
  '录音格式不受支持，请更新浏览器或系统组件，或改用文字': [
    '不支援錄音格式，請更新瀏覽器或系統元件，或改用文字',
    'Recording is unsupported. Update your browser or system components, or send text.',
    '録音形式に対応していません。ブラウザーやシステムを更新するか、文字で送信してください。',
    '녹음 형식이 지원되지 않습니다. 브라우저나 시스템을 업데이트하거나 문자로 보내세요.',
  ],
  '此设备无法解码语音，请更新系统或换用浏览器': [
    '此裝置無法解碼語音，請更新系統或改用瀏覽器',
    'Cannot decode this voice message. Update your system or try a different browser.',
    'この音声を再生できません。システムを更新するか、別のブラウザーをお試しください。',
    '음성을 재생할 수 없습니다. 시스템을 업데이트하거나 다른 브라우저를 사용하세요.',
  ],
  '录音已保存在本机，重启后可重试，退出账号后清除': [
    '錄音已儲存在本機，重新啟動後可重試，登出後清除',
    'Saved on this device. You can retry after restarting. Signing out clears the recording.',
    '録音は端末に保存され、再起動後も再送できます。ログアウトすると削除されます。',
    '녹음을 기기에 저장했습니다. 재시작해도 다시 보낼 수 있으며 로그아웃하면 삭제됩니다.',
  ],
  '附件仅保留到本次关闭，请勿退出应用': [
    '附件僅保留至本次關閉，請勿退出應用程式',
    'Keep the app open. This attachment could not be saved on this device.',
    '添付ファイルはアプリを閉じると失われます。アプリを開いたままにしてください。',
    '앱을 닫으면 첨부 파일이 사라집니다. 앱을 열어 두세요.',
  ],
  '正在恢复附件…': ['正在還原附件…', 'Restoring attachment…', '添付ファイルを復元中…', '첨부 파일 복원 중…'],
  '录音只保留到退出账号或关闭应用，重启后需重录': [
    '錄音僅保留至登出或關閉應用程式，重新啟動後需再次錄音',
    'This clip is kept until you sign out or close the app. Record again after restarting.',
    'ログアウトまたはアプリ終了まで保存されます。再起動後は録音し直してください。',
    '로그아웃하거나 앱을 닫을 때까지만 보관됩니다. 다시 시작하면 재녹음하세요.',
  ],
  语音已失效或无权访问: [
    '語音已失效或無權存取',
    'This voice message is unavailable or access was removed.',
    'この音声は無効またはアクセスできません。',
    '음성 메시지가 만료되었거나 접근 권한이 없습니다.',
  ],
}
export default voice
