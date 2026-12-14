!macro NSIS_HOOK_POSTINSTALL
  ; Remove the helper shipped by older NSIS installers.
  Delete /REBOOTOK "$INSTDIR\notepad_test_harness.exe"
!macroend
