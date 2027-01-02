; Never let the default silent Restart Manager path terminate running shells.
!macro BE_REQUIRE_IDLE
  ${If} ${FileExists} "$INSTDIR\${MAINBINARYNAME}.exe"
    Push $0
    ; OPEN_EXISTING, write access, exclusive, no truncation.
    System::Call 'kernel32::CreateFileW(w "$INSTDIR\${MAINBINARYNAME}.exe", i 0x40000000, i 0, p 0, i 3, i 0, p 0) p .r0'
    ${If} $0 == -1
      Pop $0
      SetErrorLevel 32
      ${IfNot} ${Silent}
        MessageBox MB_ICONEXCLAMATION|MB_OK "请先保存任务并退出 BashExecutor，确认安装目录可写后重试。$\r$\nClose BashExecutor and check folder permissions before retrying."
      ${EndIf}
      Abort
    ${EndIf}
    System::Call 'kernel32::CloseHandle(p r0)'
    Pop $0
  ${EndIf}
!macroend

!macro NSIS_HOOK_PREINSTALL
  !insertmacro BE_REQUIRE_IDLE
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  !insertmacro BE_REQUIRE_IDLE
!macroend

; Remove only installer metadata pointing to this exact location. Never touch
; command libraries, backups, logs or the shared WebView settings here.
!macro BE_FORGET_INSTALL publisher
  ReadRegStr $0 SHCTX "Software\${publisher}\${PRODUCTNAME}" ""
  ${If} $0 == $INSTDIR
    DeleteRegValue SHCTX "Software\${publisher}\${PRODUCTNAME}" ""
    DeleteRegValue SHCTX "Software\${publisher}\${PRODUCTNAME}" "Installer Language"
    DeleteRegKey /ifempty SHCTX "Software\${publisher}\${PRODUCTNAME}"
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTINSTALL
  !insertmacro BE_FORGET_INSTALL "github"
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $UpdateMode != 1
    !insertmacro BE_FORGET_INSTALL "${MANUFACTURER}"
  ${EndIf}
!macroend
