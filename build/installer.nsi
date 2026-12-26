; Built with: makensis build/installer.nsi (after: npx electron-builder --win dir --x64)
Unicode true
!include LogicLib.nsh
Name "Opium"
OutFile "..\dist\Opium-Setup.exe"
Icon "icon.ico"
UninstallIcon "icon.ico"
RequestExecutionLevel user
InstallDir "$LOCALAPPDATA\Programs\Opium"
SetCompressor /SOLID lzma
SetCompressorDictSize 64
ShowInstDetails nevershow
AutoCloseWindow true
BrandingText " "
VIProductVersion "0.1.1.0"
VIAddVersionKey "ProductName" "Opium"
VIAddVersionKey "FileDescription" "Opium installer"
VIAddVersionKey "FileVersion" "0.1.1"
VIAddVersionKey "LegalCopyright" "Opium"
Page instfiles
UninstPage uninstConfirm
UninstPage instfiles
!define UN "Software\Microsoft\Windows\CurrentVersion\Uninstall\Opium"

Section
  retry:
  ClearErrors
  ${If} ${FileExists} "$INSTDIR\Opium.exe"
    Delete "$INSTDIR\Opium.exe"
    ${If} ${Errors}
      MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "Opium is open. Close it, then choose Retry." /SD IDCANCEL IDRETRY retry
      Abort
    ${EndIf}
    RMDir /r "$INSTDIR"
  ${EndIf}
  ClearErrors
  SetOutPath "$INSTDIR"
  File /r "..\dist\win-unpacked\*.*"
  ${If} ${Errors}
    MessageBox MB_OK|MB_ICONSTOP "Some files couldn't be copied, so Opium isn't installed. Check your free disk space and antivirus, then run this again." /SD IDOK
    Abort
  ${EndIf}
  WriteUninstaller "$INSTDIR\Uninstall Opium.exe"
  CreateShortcut "$DESKTOP\Opium.lnk" "$INSTDIR\Opium.exe"
  CreateShortcut "$SMPROGRAMS\Opium.lnk" "$INSTDIR\Opium.exe"
  WriteRegStr HKCU "${UN}" "DisplayName" "Opium"
  WriteRegStr HKCU "${UN}" "DisplayVersion" "0.1.1"
  WriteRegStr HKCU "${UN}" "DisplayIcon" "$INSTDIR\Opium.exe"
  WriteRegStr HKCU "${UN}" "UninstallString" '"$INSTDIR\Uninstall Opium.exe"'
  WriteRegDWORD HKCU "${UN}" "NoModify" 1
  WriteRegDWORD HKCU "${UN}" "NoRepair" 1
SectionEnd

Function .onInstSuccess
  ClearErrors
  Exec '"$INSTDIR\Opium.exe"'
  ${If} ${Errors}
    MessageBox MB_OK|MB_ICONEXCLAMATION "Opium is installed but Windows didn't let it open. Your antivirus may have blocked $INSTDIR\Opium.exe." /SD IDOK
  ${EndIf}
FunctionEnd

Section "Uninstall"
  Delete "$DESKTOP\Opium.lnk"
  Delete "$SMPROGRAMS\Opium.lnk"
  RMDir /r "$INSTDIR"
  DeleteRegKey HKCU "${UN}"
SectionEnd
