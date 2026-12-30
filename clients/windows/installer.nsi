Unicode true
!include "MUI2.nsh"
!include "FileFunc.nsh"
!include "LogicLib.nsh"
!include "nsDialogs.nsh"
!define APP_ID "com.duckytwister.chat.preview"
!define APPS "Software\DuckyTwister\Chat\Preview"

Name "$(ProductTitle)"
OutFile "${ARTIFACT}\Ducky Twister-0.6.0-windows-x64.exe"
VIProductVersion "0.6.0.${BUILD}"
VIAddVersionKey "FileVersion" "0.6.0.${BUILD}"
VIAddVersionKey "ProductVersion" "0.6.0.${BUILD}"
VIAddVersionKey "Comments" "${TRACK}"
InstallDir "$LOCALAPPDATA\Programs\DuckyTwisterPreview"
RequestExecutionLevel user
SetCompressor /SOLID lzma
VIAddVersionKey "ProductName" "Ducky Twister（太鸟转转转）"
VIAddVersionKey "FileDescription" "Ducky Twister（太鸟转转转） 内测安装程序"
VIAddVersionKey "LegalCopyright" "DuckyTwister"
!define MUI_ICON "${CLIENT}\..\..\assets\icon.ico"
!define MUI_UNICON "${CLIENT}\..\..\assets\icon.ico"

Var Operation
Var DialogMode
Var Instances
Var Existing
Var Separate
Var UpgradeOnly

!define MUI_ABORTWARNING
!insertmacro MUI_PAGE_WELCOME
Page custom SelectInstance SetDirectory
!define MUI_DIRECTORYPAGE_TEXT_TOP "$(DirectoryHint)"
!define MUI_PAGE_CUSTOMFUNCTION_PRE SkipUpgradeDirectory
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_RUN "$INSTDIR\DuckyTwister.exe"
!define MUI_FINISHPAGE_RUN_NOTCHECKED
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"
!insertmacro MUI_LANGUAGE "SimpChinese"
!insertmacro MUI_LANGUAGE "TradChinese"
!insertmacro MUI_LANGUAGE "Japanese"
!insertmacro MUI_LANGUAGE "Korean"
LangString ProductTitle ${LANG_ENGLISH} "Ducky Twister"
LangString ProductTitle ${LANG_SIMPCHINESE} "太鸟转转转"
LangString ProductTitle ${LANG_TRADCHINESE} "太鳥轉轉轉"
LangString ProductTitle ${LANG_JAPANESE} "Ducky Twister"
LangString ProductTitle ${LANG_KOREAN} "Ducky Twister"
LangString DirectoryHint ${LANG_ENGLISH} "Select an existing installation to update it, or an empty local folder to create an independent instance."
LangString DirectoryHint ${LANG_SIMPCHINESE} "请选择本地目录，可包含中文和空格。选择已有的 Ducky Twister 安装目录将更新该实例，选择空目录将创建独立实例，登录信息和收藏分别保存。"
LangString DirectoryHint ${LANG_TRADCHINESE} "選擇已安裝的資料夾進行更新，或選擇空白資料夾新增獨立執行個體。"
LangString DirectoryHint ${LANG_JAPANESE} "既存のインストール先を選んで更新するか、空のフォルダーに新しいアプリを作成します。"
LangString DirectoryHint ${LANG_KOREAN} "기존 설치 폴더를 선택하면 업데이트하고 빈 폴더를 선택하면 독립된 앱을 설치합니다."
LangString ChooseMode ${LANG_ENGLISH} "Installation type"
LangString ChooseMode ${LANG_SIMPCHINESE} "选择安装方式"
LangString ChooseMode ${LANG_TRADCHINESE} "選擇安裝方式"
LangString ChooseMode ${LANG_JAPANESE} "インストール方法"
LangString ChooseMode ${LANG_KOREAN} "설치 방법 선택"
LangString ChooseHint ${LANG_ENGLISH} "Update an installation or use another account in a new folder."
LangString ChooseHint ${LANG_SIMPCHINESE} "更新已有实例，或在新目录中登录其他账号。"
LangString ChooseHint ${LANG_TRADCHINESE} "更新現有版本或在新資料夾登入其他帳號。"
LangString ChooseHint ${LANG_JAPANESE} "更新するか、別のフォルダーで他のアカウントを使えます。"
LangString ChooseHint ${LANG_KOREAN} "업데이트하거나 새 폴더에서 다른 계정으로 로그인하세요."
LangString ExistingOption ${LANG_ENGLISH} "Update this installation and keep sign-in and favorites"
LangString ExistingOption ${LANG_SIMPCHINESE} "更新已有实例，保留该目录的登录信息和收藏"
LangString ExistingOption ${LANG_TRADCHINESE} "更新並保留登入資訊和收藏"
LangString ExistingOption ${LANG_JAPANESE} "ログイン情報とお気に入りを保持して更新"
LangString ExistingOption ${LANG_KOREAN} "로그인 정보와 즐겨찾기를 유지하고 업데이트"
LangString NewOption ${LANG_ENGLISH} "Install a separate copy without changing other installations"
LangString NewOption ${LANG_SIMPCHINESE} "安装独立实例，其他实例保持不变"
LangString NewOption ${LANG_TRADCHINESE} "另行安裝，不影響其他版本"
LangString NewOption ${LANG_JAPANESE} "他のアプリに影響しない別のコピーをインストール"
LangString NewOption ${LANG_KOREAN} "다른 설치에 영향을 주지 않는 독립 앱 설치"
LangString NextFolder ${LANG_ENGLISH} "Only the installation in the folder selected on the next page will be updated."
LangString NextFolder ${LANG_SIMPCHINESE} "下一步可选择其他磁盘和目录。若选择已有安装目录，只会更新该目录。"
LangString NextFolder ${LANG_TRADCHINESE} "下一步可選其他磁碟和資料夾。只會更新選定的安裝。"
LangString NextFolder ${LANG_JAPANESE} "次の画面で選択したフォルダーだけが更新されます。"
LangString NextFolder ${LANG_KOREAN} "다음 화면에서 선택한 폴더만 업데이트합니다."
LangString MissingRuntime ${LANG_ENGLISH} "Install .NET Framework 4.8 or later first."
LangString MissingRuntime ${LANG_SIMPCHINESE} "请先安装 .NET Framework 4.8 或更新版本，再重试安装。"
LangString MissingRuntime ${LANG_TRADCHINESE} "請先安裝 .NET Framework 4.8 或更新版本。"
LangString MissingRuntime ${LANG_JAPANESE} ".NET Framework 4.8 以降をインストールしてください."
LangString MissingRuntime ${LANG_KOREAN} ".NET Framework 4.8 이상을 먼저 설치하세요."
LangString PrepareFailed ${LANG_ENGLISH} "Check temporary files, write access and available disk space."
LangString PrepareFailed ${LANG_SIMPCHINESE} "无法准备安装文件，请检查临时目录、可写权限和剩余空间。"
LangString PrepareFailed ${LANG_TRADCHINESE} "請檢查暫存資料夾、寫入權限和可用空間。"
LangString PrepareFailed ${LANG_JAPANESE} "一時フォルダー、書き込み権限、空き容量を確認してください。"
LangString PrepareFailed ${LANG_KOREAN} "임시 폴더, 쓰기 권한 및 여유 공간을 확인하세요."


Function .onInit
  SetRegView 64
  SetShellVarContext current
  StrCpy $Operation "install"
  ${GetParameters} $R0
  ClearErrors
  ${GetOptions} "$R0" "/TESTUPGRADE=" $R1
  ${IfNot} ${Errors}
    StrCpy $Operation "upgrade-test"
    StrCpy $INSTDIR "$R1"
    Return
  ${EndIf}
  ClearErrors
  ${GetOptions} "$R0" "/TEST=" $R1
  ${IfNot} ${Errors}
    StrCpy $Operation "fresh-test"
    StrCpy $INSTDIR "$R1"
    Return
  ${EndIf}
  ClearErrors
  ReadEnvStr $R1 "DUCKYTWISTER_TEST_ONLY"
  StrCmp $R1 "" +3
  SetErrorLevel 31
  Abort
  ClearErrors
  ${GetOptions} "$R0" "/UPDATEINSTANCE=" $R1
  ${IfNot} ${Errors}
    IfFileExists "$R1\.duckytwister-preview-install" +3
    SetErrorLevel 31
    Abort
    StrCpy $UpgradeOnly "yes"
    StrCpy $INSTDIR "$R1"
    ClearErrors
    ${GetOptions} "$R0" "/RELAUNCH=" $R2
    ${If} $R2 == "1"
      StrCpy $Operation "refresh"
    ${EndIf}
  ${EndIf}
  ClearErrors
  ReadRegDWORD $R0 HKLM "SOFTWARE\Microsoft\NET Framework Setup\NDP\v4\Full" "Release"
  ${If} ${Errors}
  ${OrIf} $R0 < 528040
    MessageBox MB_ICONSTOP|MB_OK "$(MissingRuntime)" /SD IDOK
    SetErrorLevel 30
    Abort
  ${EndIf}
FunctionEnd

Function SkipUpgradeDirectory
  StrCmp $UpgradeOnly "yes" 0 +2
  Abort
FunctionEnd

Function SelectInstance
  StrCmp $UpgradeOnly "yes" skip
  StrCmp $Operation "install" 0 skip
  !insertmacro MUI_HEADER_TEXT "$(ChooseMode)" "$(ChooseHint)"
  nsDialogs::Create 1018
  Pop $0
  ${NSD_CreateRadioButton} 0 4u 100% 12u "$(ExistingOption)"
  Pop $Existing
  ${NSD_CreateDropList} 12u 24u 94% 80u ""
  Pop $Instances
  ${NSD_CreateRadioButton} 0 58u 100% 12u "$(NewOption)"
  Pop $Separate
  ${NSD_CreateLabel} 12u 78u 94% 36u "$(NextFolder)"
  Pop $0
  StrCpy $0 0
  StrCpy $1 0
  scan:
    EnumRegKey $2 HKCU "${APPS}" $0
    StrCmp $2 "" scanned
    IntOp $0 $0 + 1
    ReadRegStr $3 HKCU "${APPS}\$2" "InstallMarker"
    StrCmp $3 "${APP_ID}" 0 scan
    ReadRegStr $3 HKCU "${APPS}\$2" "InstallDir"
    StrCmp $3 "" scan
    ${NSD_CB_AddString} $Instances "$3"
    IntOp $1 $1 + 1
    Goto scan
  scanned:
  StrCmp $1 0 skip
  ${NSD_CB_SetSelectionIndex} $Instances 0
  ${NSD_Check} $Existing
  nsDialogs::Show
  Return
  skip:
    Abort
FunctionEnd

Function SetDirectory
  ${NSD_GetState} $Existing $0
  ${If} $0 == ${BST_CHECKED}
    ${NSD_GetText} $Instances $INSTDIR
  ${Else}
    StrCpy $0 2
    next:
      StrCpy $INSTDIR "$LOCALAPPDATA\Programs\DuckyTwisterPreview-$0"
      IntOp $0 $0 + 1
      IfFileExists "$INSTDIR\*.*" next
  ${EndIf}
FunctionEnd

; Only execute the helper embedded in this installer, never the destination's
; Uninstall.exe, even during a legacy upgrade or interrupted transaction.
!macro Deploy
  SetOutPath "$PLUGINSDIR"
  File "${HELPER}\Deployment.exe"
  File "${HELPER}\Deployment.exe.config"
  ClearErrors
  FileOpen $0 "$PLUGINSDIR\target.txt" w
  FileWriteUTF16LE /BOM $0 "$INSTDIR"
  FileClose $0
  IfErrors failed
  StrCpy $DialogMode "interactive"
  IfSilent 0 +2
  StrCpy $DialogMode "silent"
  ClearErrors
  ExecWait '"$PLUGINSDIR\Deployment.exe" $Operation $DialogMode' $0
  IfErrors failed
  SetErrorLevel $0
  StrCmp $0 0 complete
  ; The user already cancelled the Retry dialog, so exit quietly instead
  ; of presenting an additional "installation aborted" error page.
  StrCmp $0 32 0 +2
  Quit
  Abort
  failed:
    MessageBox MB_ICONSTOP|MB_OK "$(PrepareFailed)" /SD IDOK
    SetErrorLevel 30
    Abort
  complete:
!macroend

Section "DuckyTwister"
  InitPluginsDir
  SetOutPath "$PLUGINSDIR\payload"
  File /r "${STAGE}\*.*"
  WriteUninstaller "$PLUGINSDIR\payload\Uninstall.exe"
  !insertmacro Deploy
  ${If} $Operation == "refresh"
    SetOutPath "$INSTDIR"
    Exec '"$INSTDIR\DuckyTwister.exe"'
  ${EndIf}
SectionEnd

Function un.onInit
  ; The temporary NSIS copy receives the original location in $INSTDIR.
  ; Do not recalculate it from $EXEDIR (the temporary directory).
  StrCmp "$EXEFILE" "Uninstall.exe" 0 +4
  StrCmp "$EXEDIR" "$INSTDIR" +3
  SetErrorLevel 31
  Abort
  ReadEnvStr $R1 "DUCKYTWISTER_TEST_ONLY"
  StrCmp $R1 "" normal
  StrCmp $INSTDIR $R1 checked
  SetErrorLevel 31
  Abort
  checked:
  IfFileExists "$INSTDIR\.duckytwister-test-install" normal
  SetErrorLevel 31
  Abort
  normal:
  StrCpy $Operation "remove"
  IfFileExists "$INSTDIR\.duckytwister-test-install" 0 done
  StrCpy $Operation "remove-test"
  StrCmp "$EXEPATH" "$INSTDIR\Uninstall.exe" 0 done
  StrCpy $Operation "inplace-test"
  done:
FunctionEnd

Section "Uninstall"
  InitPluginsDir
  !insertmacro Deploy
SectionEnd
