; AutoNotes NSIS Installer & Uninstaller Hooks
; Adds an explicit "Uninstall AutoNotes" shortcut in the Start Menu next to AutoNotes
; and removes it cleanly during uninstallation.

!macro NSIS_HOOK_POSTINSTALL
  CreateDirectory "$SMPROGRAMS\AutoNotes"
  CreateShortCut "$SMPROGRAMS\AutoNotes\Uninstall AutoNotes.lnk" "$INSTDIR\uninstall.exe"
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  Delete "$SMPROGRAMS\AutoNotes\Uninstall AutoNotes.lnk"
  RMDir "$SMPROGRAMS\AutoNotes"
!macroend
