Unicode true
!include "MUI2.nsh"
!include "LogicLib.nsh"
!include "Sections.nsh"
!ifndef TV_ORIGIN
  !error "Compile only with an operator-approved HTTPS origin"
!endif
!ifndef TV_VERSION
  !error "TV_VERSION is required"
!endif
!define TV_KEY "Software\AdminervaTV"
!define TV_UNINSTALL "Software\Microsoft\Windows\CurrentVersion\Uninstall\AdminervaTV"

Name "Adminerva TV"
OutFile "Adminerva-TV-Setup.exe"
InstallDir "$LOCALAPPDATA\AdminervaTV\Installer"
RequestExecutionLevel user
Icon "tv.ico"
UninstallIcon "tv.ico"
!define MUI_ABORTWARNING
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_COMPONENTS
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

Var EdgePath
Var LaunchArgs

Section "Adminerva TV (required)" SecCore
  SectionIn RO
  SetOutPath "$INSTDIR"
  File "tv.ico"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  WriteRegStr HKCU "${TV_UNINSTALL}" "DisplayName" "Adminerva TV"
  WriteRegStr HKCU "${TV_UNINSTALL}" "DisplayVersion" "${TV_VERSION}"
  WriteRegStr HKCU "${TV_UNINSTALL}" "Publisher" "Adminerva"
  WriteRegStr HKCU "${TV_UNINSTALL}" "DisplayIcon" "$INSTDIR\tv.ico"
  WriteRegStr HKCU "${TV_UNINSTALL}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${TV_UNINSTALL}" "UninstallString" '$\"$INSTDIR\Uninstall.exe$\"'
  WriteRegDWORD HKCU "${TV_UNINSTALL}" "NoModify" 1
  WriteRegDWORD HKCU "${TV_UNINSTALL}" "NoRepair" 1
SectionEnd

Section "Open automatically at Windows sign-in" SecStartup
  DetailPrint "Automatic startup selected."
SectionEnd
Section "Request fullscreen on launch" SecFullscreen
  DetailPrint "Fullscreen selected."
SectionEnd

Section "-Configure independent classroom shortcuts"
  CreateDirectory "$LOCALAPPDATA\AdminervaTV\DisplayProfile"
  StrCpy $LaunchArgs '--user-data-dir=$\"$LOCALAPPDATA\AdminervaTV\DisplayProfile$\" --app=$\"${TV_ORIGIN}/$\" --start-maximized --no-first-run'
  SectionGetFlags ${SecFullscreen} $0
  IntOp $0 $0 & ${SF_SELECTED}
  WriteRegDWORD HKCU "${TV_KEY}" "Fullscreen" $0
  ${If} $0 != 0
    StrCpy $LaunchArgs "$LaunchArgs --start-fullscreen"
  ${EndIf}
  CreateShortCut "$DESKTOP\Adminerva TV.lnk" "$EdgePath" "$LaunchArgs" "$INSTDIR\tv.ico" 0
  CreateShortCut "$SMPROGRAMS\Adminerva TV.lnk" "$EdgePath" "$LaunchArgs" "$INSTDIR\tv.ico" 0
  SectionGetFlags ${SecStartup} $0
  IntOp $0 $0 & ${SF_SELECTED}
  WriteRegDWORD HKCU "${TV_KEY}" "Startup" $0
  Delete "$SMSTARTUP\Adminerva TV.lnk"
  ${If} $0 != 0
    CreateShortCut "$SMSTARTUP\Adminerva TV.lnk" "$EdgePath" "$LaunchArgs" "$INSTDIR\tv.ico" 0
  ${EndIf}
SectionEnd

Function .onInit
  SetShellVarContext current
  StrCpy $INSTDIR "$LOCALAPPDATA\AdminervaTV\Installer"
  StrCpy $EdgePath "$PROGRAMFILES32\Microsoft\Edge\Application\msedge.exe"
  ${IfNot} ${FileExists} "$EdgePath"
    StrCpy $EdgePath "$PROGRAMFILES64\Microsoft\Edge\Application\msedge.exe"
  ${EndIf}
  ${IfNot} ${FileExists} "$EdgePath"
    StrCpy $EdgePath "$LOCALAPPDATA\Microsoft\Edge\Application\msedge.exe"
  ${EndIf}
  ${IfNot} ${FileExists} "$EdgePath"
    MessageBox MB_OK|MB_ICONSTOP "Microsoft Edge is required. Contact school IT." /SD IDOK
    Abort
  ${EndIf}
  ClearErrors
  ReadRegDWORD $0 HKCU "${TV_KEY}" "Startup"
  ${IfNot} ${Errors}
    ${If} $0 == 0
      !insertmacro UnselectSection ${SecStartup}
    ${EndIf}
  ${EndIf}
  ClearErrors
  ReadRegDWORD $0 HKCU "${TV_KEY}" "Fullscreen"
  ${IfNot} ${Errors}
    ${If} $0 == 0
      !insertmacro UnselectSection ${SecFullscreen}
    ${EndIf}
  ${EndIf}
FunctionEnd

Section "Uninstall"
  SetShellVarContext current
  ; Remove only TV installer-owned paths; never delete personal data or
  ; the dedicated profile. Adviser revocation remains server-authoritative.
  Delete "$DESKTOP\Adminerva TV.lnk"
  Delete "$SMPROGRAMS\Adminerva TV.lnk"
  Delete "$SMSTARTUP\Adminerva TV.lnk"
  DeleteRegKey HKCU "${TV_UNINSTALL}"
  DeleteRegKey HKCU "${TV_KEY}"
  Delete "$INSTDIR\tv.ico"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
SectionEnd
