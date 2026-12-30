const compat: Record<string, [string, string, string, string]> = {
  需要更新: ['需要更新', 'Update required', '更新が必要です', '업데이트 필요'],
  连接已暂停: ['連線已暫停', 'Connection paused', '接続を一時停止しました', '연결 일시 중지'],
  '服务端版本较旧，无法确认更新。请联系管理员升级服务。': [
    '伺服器版本較舊，無法確認更新。請聯絡管理員升級服務。',
    'This server cannot check builds. Ask the administrator to upgrade it.',
    'サーバーが古く、更新を確認できません。管理者に連絡してください。',
    '서버 버전이 오래되어 확인할 수 없습니다. 관리자에게 문의하세요.',
  ],
  '当前构建已停用。': [
    '此版本已停用。',
    'This build has been disabled.',
    'このビルドは無効です。',
    '현재 빌드는 사용 중지되었습니다.',
  ],
  '当前构建低于服务支持的最低版本。': [
    '目前版本低於服務支援的最低版本。',
    'Your build is below the supported minimum.',
    '最低対応ビルドを下回っています。',
    '최소 지원 빌드보다 낮습니다.',
  ],
  '客户端与服务端协议不兼容。': [
    '用戶端與伺服器協定不相容。',
    'Client and server protocols are incompatible.',
    '通信プロトコルに互換性がありません。',
    '클라이언트와 서버 프로토콜이 호환되지 않습니다.',
  ],
  '无法核对兼容性，请检查网络。': [
    '無法確認相容性，請檢查網路。',
    'Check your connection and retry the compatibility check.',
    'ネットワークを確認して再試行してください。',
    '네트워크 연결을 확인하세요.',
  ],
  '未能重新确认兼容性，仍暂停连接。': [
    '無法重新確認相容性，連線仍暫停。',
    'The check failed. The previous restriction still applies.',
    '再確認できないため接続制限が続きます。',
    '다시 확인하지 못해 제한이 유지됩니다.',
  ],
  '暂时无法核实服务版本。': [
    '暫時無法核實服務版本。',
    'Service version could not be verified.',
    'サーバーのバージョンを確認できません。',
    '서비스 버전을 확인할 수 없습니다.',
  ],
  最低支持构建: ['最低支援組建', 'Minimum build', '最低ビルド', '최소 빌드'],
  '更新后重新启动即可继续。': [
    '更新並重新啟動後即可繼續。',
    'Update and restart to continue.',
    '更新後に再起動してください。',
    '업데이트 후 다시 시작하세요.',
  ],
  '重新检查通过后会自动恢复连接。': [
    '重新檢查通過後會自動恢復連線。',
    'Connection resumes when the check succeeds.',
    '確認後に自動で再接続します。',
    '확인되면 자동으로 연결됩니다.',
  ],
  '暂时没有适用的升级包，请稍后重试。': [
    '暫時沒有適用的更新，請稍後再試。',
    'No compatible update is available. Retry later.',
    '対応する更新はありません。後でもう一度お試しください。',
    '적합한 업데이트가 없습니다. 나중에 다시 시도하세요.',
  ],
  退出应用: ['退出應用程式', 'Exit app', 'アプリを終了', '앱 종료'],
}
export default compat
