; Portable AI Bus Setup. One file that unpacks the setup window into a temporary folder, opens it, and cleans up afterwards.
; Nothing is installed here. The window does that, after the user pressed Install.
Unicode true
!include "MUI2.nsh"
!include "FileFunc.nsh"
!include "LogicLib.nsh"
Name "Portable AI Bus"
OutFile "${OUT}"
Icon "${APP}\resources\app\setup\app\icon.ico"
UninstallIcon "${APP}\resources\app\setup\app\icon.ico"
!define MUI_ICON "${APP}\resources\app\setup\app\icon.ico"
!define MUI_UNICON "${APP}\resources\app\setup\app\icon.ico"
RequestExecutionLevel user
SetCompressor /SOLID lzma
SetCompressorDictSize 64
CRCCheck force
ManifestDPIAware true
BrandingText " "
Caption "Portable AI Bus Setup"
AutoCloseWindow true
ShowInstDetails nevershow
VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "Portable AI Bus"
VIAddVersionKey "FileDescription" "Portable AI Bus Setup"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "ProductVersion" "${VERSION}"
VIAddVersionKey "CompanyName" "Hymlock Groves"
VIAddVersionKey "LegalCopyright" "MIT license"
!define MUI_PAGE_HEADER_TEXT "Getting setup ready"
!define MUI_PAGE_HEADER_SUBTEXT "Nothing is installed yet. The setup window opens in a moment."
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

Section
  InitPluginsDir
  ; A folder of its own for every start, so that two starts never share files.
  GetTempFileName $INSTDIR
  Delete $INSTDIR
  CreateDirectory $INSTDIR
  SetOutPath $INSTDIR
  File /r "${APP}\*"
  WriteUninstaller "$INSTDIR\Remove setup.exe"
  SetOutPath $TEMP
  HideWindow
  ${GetParameters} $0
  ; The window's own temporary files. Windows' installer kit deletes this folder when this program ends.
  System::Call 'kernel32::SetEnvironmentVariable(t "PORTABLE_AI_BUS_SETUP_WINDOW", t "$PLUGINSDIR\window")'
  ClearErrors
  ExecWait '"$INSTDIR\Portable AI Bus.exe" $0' $1
  ${If} ${Errors}
    MessageBox MB_ICONEXCLAMATION "The setup window couldn't be opened. Nothing was changed." /SD IDOK
    StrCpy $1 1
  ${EndIf}
  !include "${OWN}"
  RMDir "$INSTDIR"
  SetErrorLevel $1
SectionEnd

; Takes away the window's own folder after an uninstall. It removes only files that came with it, each by its own name.
Function un.onInit
  ; Only the setup window starts this, after it removed the bus. Opened by hand, it changes nothing.
  ${IfNot} ${Silent}
    MessageBox MB_ICONINFORMATION "To uninstall the bus, open Portable AI Bus in the Start menu and choose Uninstall."
    Abort
  ${EndIf}
  IfFileExists "$INSTDIR\resources\app\setup\app\main.js" +2 0
    Abort
  StrCpy $2 0
again:
  ClearErrors
  FileOpen $3 "$INSTDIR\Portable AI Bus.exe" a
  ${If} ${Errors}
    IntOp $2 $2 + 1
    ${If} $2 > 120
      Abort
    ${EndIf}
    Sleep 500
    Goto again
  ${EndIf}
  FileClose $3
FunctionEnd
Section "Uninstall"
  SetOutPath $TEMP
  !include "${OWN}"
  RMDir "$INSTDIR"
  ; The window's browser files, a folder that only this program uses.
  RMDir /r "$LOCALAPPDATA\Portable AI Bus\window"
  RMDir "$LOCALAPPDATA\Portable AI Bus"
  ; The window left this list for the case that this program can't run.
  ; It stays if a file couldn't go, so that a new install still knows these files.
  ${IfNot} ${FileExists} "$INSTDIR\*.*"
    Delete "$INSTDIR\..\setup-files.json"
    Delete "$INSTDIR\..\setup-files.copy.json"
  ${EndIf}
  ; The bus's folder goes too, but only if nothing is left in it.
  RMDir "$INSTDIR\.."
SectionEnd
