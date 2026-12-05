; Extra steps for the NSIS installer (bundle.windows.nsis.installerHooks).
;
; Uninstalling removes the install-path key the installer wrote under HKCU\Software, so nothing of
; SHADOW HUB's registry footprint is left. The library folder is kept on purpose: it is the
; person's own data (their games, play time and save backups).
!macro NSIS_HOOK_POSTUNINSTALL
  DeleteRegKey HKCU "Software\SHADOW HUB"
!macroend
