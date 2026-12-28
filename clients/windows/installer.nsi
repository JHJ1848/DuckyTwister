Unicode true
!include "MUI2.nsh"
!include "FileFunc.nsh"
!include "LogicLib.nsh"

!ifndef CLIENT
  !define CLIENT "."
!endif
!ifndef STAGE
  !define STAGE "${CLIENT}\out\stage"
!endif
!ifndef FILELIST
  !define FILELIST "${CLIENT}\out\stage-files.nsh"
!endif
!ifndef ARTIFACT
  !define ARTIFACT "${CLIENT}\..\..\artifacts\windows"
!endif

!define APP_ID "com.duckytwister.chat.preview"
!define APP_REG "Software\DuckyTwister\Chat\Preview\${APP_ID}"
!define UNINSTALL_REG "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP_ID}"
!define LEGACY_APP_REG "Software\DuckyTwister\Preview"

Name "Ducky Twister（太鸟转转转聊天室） 内测版"
OutFile "${ARTIFACT}\Ducky Twister-0.1.0-windows-x64.exe"
InstallDir "$LOCALAPPDATA\Programs\DuckyTwisterPreview"
RequestExecutionLevel user
SetCompressor /SOLID lzma
VIProductVersion "0.1.0.0"
VIAddVersionKey "ProductName" "Ducky Twister（太鸟转转转聊天室）"
VIAddVersionKey "FileVersion" "0.1.0.0"
VIAddVersionKey "ProductVersion" "0.1.0 Preview"
VIAddVersionKey "FileDescription" "Ducky Twister（太鸟转转转聊天室） 内测安装程序"
VIAddVersionKey "LegalCopyright" "DuckyTwister"
!if /FileExists "${CLIENT}\..\..\assets\icon.ico"
  Icon "${CLIENT}\..\..\assets\icon.ico"
  UninstallIcon "${CLIENT}\..\..\assets\icon.ico"
!endif

!include "${FILELIST}"

; A substituted junction must never redirect deletion into another directory.
!macro CheckFolder FOLDER
  System::Call 'kernel32::GetFileAttributesW(w "${FOLDER}") i.r3'
  ${If} $3 != -1
    IntOp $3 $3 & 0x400
    StrCmp $3 0 0 uninstall_redirected
  ${EndIf}
!macroend

; Detect a held DLL or other in-use file before touching the executable.
!macro CheckDeleteAccess TARGET
  ${If} ${FileExists} "${TARGET}"
    System::Call 'kernel32::CreateFileW(w "${TARGET}", i 0x10000, i 7, p 0, i 3, i 0, p 0) p.r3'
    StrCmp $3 "-1" uninstall_busy
    System::Call 'kernel32::CloseHandle(p r3)'
  ${EndIf}
!macroend

Var IsTestInstall
Var TestInstallDir
Var SearchHandle
Var SearchName
Var TargetHasFiles

!define MUI_ABORTWARNING
!define MUI_FINISHPAGE_RUN "$INSTDIR\DuckyTwister.exe"
!define MUI_FINISHPAGE_RUN_TEXT "启动Ducky Twister"
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "SimpChinese"

Function .onInit
  StrCpy $IsTestInstall "0"
  StrCpy $TestInstallDir ""
  ${GetParameters} $R0
  ClearErrors
  ${GetOptions} "$R0" "/TEST=" $TestInstallDir
  IfErrors normal_install_path

  StrCpy $IsTestInstall "1"
  StrCmp $TestInstallDir "" invalid_test_path
  ClearErrors
  CreateDirectory "$TestInstallDir"
  IfErrors invalid_test_path
  GetFullPathName $INSTDIR "$TestInstallDir"
  StrCmp $INSTDIR "$LOCALAPPDATA\Programs\DuckyTwisterPreview" invalid_test_path
  IfErrors invalid_test_path
  StrCpy $TargetHasFiles "0"
  FindFirst $SearchHandle $SearchName "$INSTDIR\*"
  IfErrors test_path_empty
test_path_scan:
  StrCmp $SearchName "." test_path_next
  StrCmp $SearchName ".." test_path_next
  StrCpy $TargetHasFiles "1"
  Goto test_path_done
test_path_next:
  FindNext $SearchHandle $SearchName
  StrCmp $SearchName "" test_path_done
  Goto test_path_scan
test_path_done:
  FindClose $SearchHandle
  StrCmp $TargetHasFiles "0" test_path_empty
  MessageBox MB_ICONSTOP|MB_OK "/TEST 目标目录必须为空：$INSTDIR" /SD IDOK
  SetErrorLevel 30
  Abort
test_path_empty:
  Return

normal_install_path:
  StrCpy $INSTDIR "$LOCALAPPDATA\Programs\DuckyTwisterPreview"
  SetRegView 64
  ReadRegDWORD $R0 HKLM "SOFTWARE\Microsoft\NET Framework Setup\NDP\v4\Full" "Release"
  IfErrors missing_dotnet_framework_48
  IntCmp $R0 528040 dotnet_framework_48_ready missing_dotnet_framework_48 dotnet_framework_48_ready
dotnet_framework_48_ready:
  Goto check_legacy_install
missing_dotnet_framework_48:
  MessageBox MB_ICONSTOP|MB_OK "安装Ducky Twister需要 .NET Framework 4.8 或更新版本。Windows 10/11 通常已包含该运行环境。请先通过 Windows 更新补齐运行环境后再安装；此安装程序不会静默安装全局依赖。" /SD IDOK
  SetErrorLevel 30
  Abort

check_legacy_install:
  ; This path belonged to an earlier prototype. It stays untouched so its
  ; uninstaller cannot remove files that the new installer does not own.
  SetRegView 32
  ReadRegStr $R0 HKCU "${LEGACY_APP_REG}" "InstallDir"
  IfErrors check_current_install
  StrCmp $R0 "" check_current_install
  MessageBox MB_ICONINFORMATION|MB_OK "检测到旧版Ducky Twister，位于：$R0$\r$\n$\r$\n新版会安装到独立目录，不会覆盖或删除旧版文件、快捷方式或注册表。旧版可稍后从 Windows 设置的‘应用’中单独卸载。" /SD IDOK

check_current_install:
  SetRegView 64
  IfFileExists "$INSTDIR\.duckytwister-preview-install" current_marker_found no_install_marker
current_marker_found:
  ClearErrors
  FileOpen $R0 "$INSTDIR\.duckytwister-preview-install" r
  IfErrors invalid_existing_install
  FileRead $R0 $R1
  FileClose $R0
  StrCmp $R1 "${APP_ID}" 0 invalid_existing_install
  IfFileExists "$INSTDIR\Uninstall.exe" check_current_registry invalid_existing_install

no_install_marker:
  StrCpy $TargetHasFiles "0"
  FindFirst $SearchHandle $SearchName "$INSTDIR\*"
  IfErrors check_current_registry
new_install_path_scan:
  StrCmp $SearchName "." new_install_path_next
  StrCmp $SearchName ".." new_install_path_next
  StrCpy $TargetHasFiles "1"
  Goto new_install_path_done
new_install_path_next:
  FindNext $SearchHandle $SearchName
  StrCmp $SearchName "" new_install_path_done
  Goto new_install_path_scan
new_install_path_done:
  FindClose $SearchHandle
  StrCmp $TargetHasFiles "0" check_current_registry
  Goto invalid_existing_install

check_current_registry:
  System::Call 'advapi32::RegOpenKeyExW(p 0x80000001, w "${APP_REG}", i 0, i 0x20019, *p .r0) i.r1'
  StrCmp $1 2 no_current_registry
  StrCmp $1 0 current_registry_found invalid_registry_state
current_registry_found:
  System::Call 'advapi32::RegCloseKey(p $0)'
  ReadRegStr $R0 HKCU "${APP_REG}" "InstallMarker"
  StrCmp $R0 "${APP_ID}" 0 invalid_registry_state
  IfFileExists "$INSTDIR\.duckytwister-preview-install" 0 invalid_registry_state
  IfFileExists "$INSTDIR\Uninstall.exe" 0 invalid_registry_state
  ReadRegStr $R0 HKCU "${APP_REG}" "InstallDir"
  StrCmp $R0 "$INSTDIR" 0 invalid_registry_state
  Return
no_current_registry:
  IfFileExists "$INSTDIR\.duckytwister-preview-install" invalid_registry_state
  Return

invalid_test_path:
  MessageBox MB_ICONSTOP|MB_OK "无法使用 /TEST 目标目录。请指定可写的空目录，例如：/TEST=$\"D:\DuckyTwister-Test$\"。" /SD IDOK
  SetErrorLevel 30
  Abort
invalid_existing_install:
  MessageBox MB_ICONSTOP|MB_OK "安装目录已包含其他文件，安装程序不会覆盖：$INSTDIR$\r$\n$\r$\n请先确认并清空该目录，或联系管理员。" /SD IDOK
  SetErrorLevel 30
  Abort
invalid_registry_state:
  MessageBox MB_ICONSTOP|MB_OK "Ducky Twister的安装注册信息与目标目录不一致。为了避免覆盖其他程序或注册表，本次安装已停止。" /SD IDOK
  SetErrorLevel 30
  Abort
FunctionEnd

Section "DuckyTwister" SEC_MAIN
  SetShellVarContext current

  StrCmp $IsTestInstall "1" install_payload
  IfFileExists "$INSTDIR\.duckytwister-preview-install" 0 install_payload
  IfFileExists "$INSTDIR\Uninstall.exe" 0 install_payload
  ClearErrors
  ExecWait '"$INSTDIR\Uninstall.exe" /S _?=$INSTDIR' $R0
  IfErrors previous_install_cleanup_failed
  StrCmp $R0 "0" verify_previous_install_removed
  MessageBox MB_ICONSTOP|MB_OK "卸载旧版Ducky Twister失败，安装已停止。请关闭Ducky Twister后重试。" /SD IDOK
  SetErrorLevel 30
  Abort
verify_previous_install_removed:
  IfFileExists "$INSTDIR\.duckytwister-preview-install" previous_install_cleanup_failed
  IfFileExists "$INSTDIR\DuckyTwister.exe" previous_install_cleanup_failed
  Delete "$INSTDIR\Uninstall.exe"
  StrCpy $TargetHasFiles "0"
  FindFirst $SearchHandle $SearchName "$INSTDIR\*"
  IfErrors install_payload
previous_install_scan:
  StrCmp $SearchName "." previous_install_next
  StrCmp $SearchName ".." previous_install_next
  StrCpy $TargetHasFiles "1"
  Goto previous_install_done
previous_install_next:
  FindNext $SearchHandle $SearchName
  StrCmp $SearchName "" previous_install_done
  Goto previous_install_scan
previous_install_done:
  FindClose $SearchHandle
  StrCmp $TargetHasFiles "0" install_payload
previous_install_cleanup_failed:
  MessageBox MB_ICONSTOP|MB_OK "旧版卸载后仍有文件留在安装目录。为避免覆盖这些文件，本次安装已停止：$INSTDIR" /SD IDOK
  SetErrorLevel 30
  Abort

install_payload:
  SetOutPath "$INSTDIR"
  !insertmacro InstallPayload
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  FileOpen $R0 "$INSTDIR\.duckytwister-preview-install" w
  FileWrite $R0 "${APP_ID}"
  FileClose $R0

  StrCmp $IsTestInstall "1" mark_test_install

  StrCpy $R0 "$SMPROGRAMS\Ducky Twister（内测）"
  CreateDirectory "$R0"
  IfFileExists "$R0\Ducky Twister（内测）.lnk" shortcut_start_menu_exists
  CreateShortcut "$R0\Ducky Twister（内测）.lnk" "$INSTDIR\DuckyTwister.exe" "" "$INSTDIR\DuckyTwister.exe"
  FileOpen $R1 "$INSTDIR\.owns-start-menu-shortcut" w
  FileWrite $R1 "1"
  FileClose $R1
shortcut_start_menu_exists:

  IfFileExists "$DESKTOP\Ducky Twister（内测）.lnk" shortcut_desktop_exists
  CreateShortcut "$DESKTOP\Ducky Twister（内测）.lnk" "$INSTDIR\DuckyTwister.exe" "" "$INSTDIR\DuckyTwister.exe"
  FileOpen $R1 "$INSTDIR\.owns-desktop-shortcut" w
  FileWrite $R1 "1"
  FileClose $R1
shortcut_desktop_exists:

  WriteRegStr HKCU "${APP_REG}" "InstallMarker" "${APP_ID}"
  WriteRegStr HKCU "${APP_REG}" "InstallDir" "$INSTDIR"
  WriteRegStr HKCU "${UNINSTALL_REG}" "DisplayName" "Ducky Twister（太鸟转转转聊天室） 内测版"
  WriteRegStr HKCU "${UNINSTALL_REG}" "DisplayVersion" "0.1.0"
  WriteRegStr HKCU "${UNINSTALL_REG}" "Publisher" "DuckyTwister"
  WriteRegStr HKCU "${UNINSTALL_REG}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINSTALL_REG}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegStr HKCU "${UNINSTALL_REG}" "QuietUninstallString" '"$INSTDIR\Uninstall.exe" /S'
  WriteRegDWORD HKCU "${UNINSTALL_REG}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINSTALL_REG}" "NoRepair" 1
  Goto install_done

mark_test_install:
  FileOpen $R0 "$INSTDIR\.duckytwister-test-install" w
  FileWrite $R0 "1"
  FileClose $R0

install_done:
SectionEnd

Function un.onInit
  SetShellVarContext current
  SetRegView 64
  ; NSIS runs a temp copy. INSTDIR points to the original installation.
  StrCpy $IsTestInstall "0"
  StrCmp $INSTDIR "" invalid_uninstaller_path
  ClearErrors
  GetFullPathName $R2 "$INSTDIR"
  IfErrors invalid_uninstaller_path
  StrCpy $INSTDIR "$R2"
  FileOpen $R0 "$INSTDIR\.duckytwister-preview-install" r
  IfErrors invalid_uninstaller_path
  FileRead $R0 $R1
  FileClose $R0
  StrCmp $R1 "${APP_ID}" 0 invalid_uninstaller_path

  IfFileExists "$INSTDIR\.duckytwister-test-install" test_uninstaller_path
  StrCmp $INSTDIR "$LOCALAPPDATA\Programs\DuckyTwisterPreview" 0 invalid_uninstaller_path
  ReadRegStr $R0 HKCU "${APP_REG}" "InstallDir"
  StrCmp $R0 "$INSTDIR" 0 invalid_uninstaller_path
  ReadRegStr $R0 HKCU "${APP_REG}" "InstallMarker"
  StrCmp $R0 "${APP_ID}" uninstaller_path_valid invalid_uninstaller_path

test_uninstaller_path:
  StrCmp $INSTDIR "$LOCALAPPDATA\Programs\DuckyTwisterPreview" invalid_uninstaller_path
  FileOpen $R0 "$INSTDIR\.duckytwister-test-install" r
  IfErrors invalid_uninstaller_path
  FileRead $R0 $R1
  FileClose $R0
  StrCmp $R1 "1" 0 invalid_uninstaller_path
  StrCpy $IsTestInstall "1"
  Goto uninstaller_path_valid

invalid_uninstaller_path:
  MessageBox MB_ICONSTOP|MB_OK "此目录缺少有效的Ducky Twister安装标记。卸载已停止，文件保持原样。" /SD IDOK
  SetErrorLevel 31
  Abort
uninstaller_path_valid:
FunctionEnd

Section "Uninstall"
  SetShellVarContext current
  SetOutPath "$TEMP"
  !insertmacro CheckUninstallPaths
  Delete "$INSTDIR\DuckyTwister.exe"
  IfFileExists "$INSTDIR\DuckyTwister.exe" uninstall_busy
  !insertmacro UninstallPayload
  !insertmacro RemoveEmptyDirs
  StrCmp $IsTestInstall "1" test_uninstall normal_uninstall

test_uninstall:
  Delete "$INSTDIR\.duckytwister-test-install"
  Goto uninstall_clean

normal_uninstall:
  DeleteRegKey HKCU "${APP_REG}"
  DeleteRegKey HKCU "${UNINSTALL_REG}"
  IfFileExists "$INSTDIR\.owns-start-menu-shortcut" 0 skip_start_menu_shortcut
  Delete "$SMPROGRAMS\Ducky Twister（内测）\Ducky Twister（内测）.lnk"
  Delete "$INSTDIR\.owns-start-menu-shortcut"
  RMDir "$SMPROGRAMS\Ducky Twister（内测）"
skip_start_menu_shortcut:
  IfFileExists "$INSTDIR\.owns-desktop-shortcut" 0 skip_desktop_shortcut
  Delete "$DESKTOP\Ducky Twister（内测）.lnk"
  Delete "$INSTDIR\.owns-desktop-shortcut"
skip_desktop_shortcut:

uninstall_clean:
  Delete "$INSTDIR\.duckytwister-preview-install"
  ; In upgrade mode (_?=...) the parent removes the old uninstaller.
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  SetErrorLevel 0
  Goto uninstall_done
uninstall_redirected:
  MessageBox MB_ICONSTOP|MB_OK "安装目录已被重定向。为保护其他文件，卸载已停止。" /SD IDOK
  SetErrorLevel 33
  Abort
uninstall_busy:
  MessageBox MB_ICONSTOP|MB_OK "程序文件被占用。请关闭Ducky Twister后重新卸载。" /SD IDOK
  SetErrorLevel 32
  Abort
uninstall_done:
SectionEnd
