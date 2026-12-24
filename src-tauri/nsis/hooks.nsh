; AgentLink Studio installer hooks (Tauri NSIS template).
; Warn GUI users who changed the per-user default directory. Low-integrity
; workspace folders (e.g. a sandboxed project's dist/) make the installed app
; fail to write %APPDATA%; silent installs (CI) keep working with custom /D=.
!include "LogicLib.nsh"

!macro NSIS_HOOK_PREINSTALL
  ${IfNot} ${Silent}
    StrCmp $INSTDIR "$LOCALAPPDATA\AgentLink Studio" agentlink_default_install_dir_ok
      MessageBox MB_YESNO|MB_ICONEXCLAMATION|MB_DEFBUTTON2 \
        "AgentLink Studio recommends the default per-user folder:$\r$\n$LOCALAPPDATA\AgentLink Studio$\r$\n$\r$\nYou selected:$\r$\n$INSTDIR$\r$\n$\r$\nIf this folder is inside a sandboxed workspace or a Git repository (for example a 'dist' folder), or is not writable by your user, the application may fail to start.$\r$\n$\r$\nContinue with this custom folder?" \
        IDYES agentlink_default_install_dir_ok
      Abort
    agentlink_default_install_dir_ok:
  ${EndIf}
!macroend
