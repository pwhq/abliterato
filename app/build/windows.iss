[Setup]
AppId=com.abliterato.desktop
AppName=Abliterato
AppVersion={#AppVersion}
AppPublisher=Paraworks LLC
DefaultDirName={localappdata}\Programs\Abliterato
DisableProgramGroupPage=yes
Uninstallable=not IsQualification
PrivilegesRequired=lowest
ArchitecturesAllowed=x64os
ArchitecturesInstallIn64BitMode=x64os
#if Ver >= EncodeVer(7, 0, 0)
SetupArchitecture=x64
#endif
UninstallDisplayIcon={app}\Abliterato.exe
SetupIconFile=icon.ico
Compression=lzma2/fast
SolidCompression=yes
#ifdef SignRelease
SignTool=release
SignedUninstaller=yes
#endif

[Files]
Source: "{#SourceDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{userprograms}\Abliterato"; Filename: "{app}\Abliterato.exe"; AppUserModelID: "com.abliterato.desktop"; AppUserModelToastActivatorCLSID: "B1D7D5B7-2105-46CD-A3B4-2A8478BDC862"; Check: not IsQualification

[Run]
Filename: "{app}\Abliterato.exe"; Description: "Open Abliterato"; Flags: postinstall nowait skipifsilent

[Code]
function IsQualification: Boolean;
var
  I: Integer;
begin
  Result := False;
  for I := 1 to ParamCount do
    if CompareText(ParamStr(I), '/QUALIFY') = 0 then Result := True;
end;
