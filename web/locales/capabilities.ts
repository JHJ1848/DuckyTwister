const capabilities: Record<string, [string, string, string, string]> = {
  新建: ['新增', 'New', '新規', '새로 만들기'],
  '会话已切换，请重试': [
    '會話已切換，請重試',
    'Chat changed. Please try again.',
    'チャットが切り替わりました。もう一度お試しください。',
    '대화가 변경되었습니다. 다시 시도하세요.',
  ],
  '服务未启用提及，请重试连接或联系管理员': [
    '服務未啟用提及，請重新連線或聯絡管理員',
    'Mentions unavailable. Reconnect or contact the administrator.',
    'メンションは無効です。再接続するか管理者にご連絡ください。',
    '멘션이 비활성화되었습니다. 다시 연결하거나 관리자에게 문의하세요.',
  ],
  '成员服务暂不可用，请联系管理员检查路由': [
    '成員服務暫時無法使用，請聯絡管理員檢查路由',
    'Member directory unavailable. Ask the administrator to check routing.',
    'メンバー検索を利用できません。管理者にルーティングの確認を依頼してください。',
    '멤버 서비스를 이용할 수 없습니다. 관리자에게 경로 확인을 요청하세요.',
  ],
  '无法查看该会话成员，请检查会话权限': [
    '無法查看此會話成員，請檢查權限',
    'Cannot view members. Check chat permissions.',
    'メンバーを表示できません。チャットの権限を確認してください。',
    '멤버를 볼 수 없습니다. 대화 권한을 확인하세요.',
  ],
  禁言期间无法提及成员: [
    '禁言期間無法提及成員',
    'You cannot mention members while muted.',
    '発言禁止中はメンションできません。',
    '발언 제한 중에는 멤버를 멘션할 수 없습니다.',
  ],
  禁言期间无法发送附件: [
    '禁言期間無法傳送附件',
    'You cannot send attachments while muted.',
    '発言禁止中は添付ファイルを送信できません。',
    '발언 제한 중에는 첨부 파일을 보낼 수 없습니다.',
  ],
  '服务未启用文件与原图，请重试连接或联系管理员': [
    '服務未啟用檔案與原圖，請重新連線或聯絡管理員',
    'Files and originals unavailable. Reconnect or contact the administrator.',
    'ファイルと原画は無効です。再接続するか管理者にご連絡ください。',
    '파일과 원본 사진이 비활성화되었습니다. 다시 연결하거나 관리자에게 문의하세요.',
  ],
  '服务未启用语音，请重试连接或联系管理员': [
    '服務未啟用語音，請重新連線或聯絡管理員',
    'Voice messages unavailable. Reconnect or contact the administrator.',
    '音声メッセージは無効です。再接続するか管理者にご連絡ください。',
    '음성 메시지가 비활성화되었습니다. 다시 연결하거나 관리자에게 문의하세요.',
  ],
  '服务未启用好友和群聊，请联系管理员升级': [
    '服務未啟用好友和群聊，請聯絡管理員升級',
    'Friends and groups unavailable. Ask the administrator to upgrade.',
    '友だちとグループは無効です。管理者に更新を依頼してください。',
    '친구와 그룹 채팅이 비활성화되었습니다. 관리자에게 업그레이드를 요청하세요.',
  ],
  '服务未启用语音、提及、文件与原图': [
    '服務未啟用語音、提及、檔案與原圖',
    'Voice, mentions, files and originals unavailable',
    '音声、メンション、ファイル、原画は無効です',
    '음성, 멘션, 파일, 원본 사진을 이용할 수 없습니다',
  ],
  服务未启用语音与提及: [
    '服務未啟用語音與提及',
    'Voice and mentions unavailable',
    '音声とメンションは無効です',
    '음성과 멘션을 이용할 수 없습니다',
  ],
  服务未启用文件与原图: [
    '服務未啟用檔案與原圖',
    'Files and originals unavailable',
    'ファイルと原画は無効です',
    '파일과 원본 사진을 이용할 수 없습니다',
  ],
}
export default capabilities
