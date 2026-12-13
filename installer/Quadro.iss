; Instalador do Quadro (Inno Setup 6). Gerado por tools/publish.ps1:
;   ISCC /DAppVersion=x.y.z installer\Quadro.iss
; Instala por usuário (sem admin) em %LOCALAPPDATA%\Programs\Quadro.
; Os dados (%APPDATA%\Quadro) nunca fazem parte do pacote: só são apagados se o usuário pedir ao desinstalar.

#ifndef AppVersion
  #define AppVersion "0.1.0"
#endif

[Setup]
AppId={{7B2F4C1E-5A93-4D0B-9E6A-3C8D1F2A6B74}
AppName=Quadro
AppVersion={#AppVersion}
AppVerName=Quadro {#AppVersion}
AppPublisher=Bruno Koch Dal Castel
DefaultDirName={autopf}\Quadro
DisableDirPage=yes
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
OutputDir=..\artifacts
OutputBaseFilename=Quadro-Setup
SetupIconFile=..\build\icon.ico
UninstallDisplayIcon={app}\Quadro.exe
UninstallDisplayName=Quadro
WizardStyle=modern
Compression=lzma2/max
SolidCompression=yes
CloseApplications=yes
ShowLanguageDialog=no

[Languages]
Name: "brazilianportuguese"; MessagesFile: "compiler:Languages\BrazilianPortuguese.isl"

[CustomMessages]
DeleteData=Apagar também os dados do Quadro (%1)?%n%nEscolha "Não" para manter projetos, notas e conversas numa reinstalação.
StopFailed=Não foi possível fechar o Quadro. Feche-o pela bandeja (Sair, Encerrar tudo) e rode o instalador de novo.

[InstallDelete]
; An upgrade must not keep files from the previous version: the app checks resources\node against the
; manifest shipped with it and refuses to start when a stale file is left there.
Type: filesandordirs; Name: "{app}\resources"

[Files]
Source: "..\dist\win-unpacked\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{autoprograms}\Quadro"; Filename: "{app}\Quadro.exe"
Name: "{autodesktop}\Quadro"; Filename: "{app}\Quadro.exe"; Tasks: desktopicon

[Tasks]
Name: "desktopicon"; Description: "Criar um atalho na área de trabalho"; Flags: unchecked

[Run]
Filename: "{app}\Quadro.exe"; Description: "Abrir o Quadro"; Flags: nowait postinstall skipifsilent
; Atualização pelo próprio app (/SILENT /RELAUNCH=1): reabre o Quadro ao terminar.
Filename: "{app}\Quadro.exe"; Flags: nowait; Check: ShouldRelaunch

[Code]
// Fecha o app e o daemon (node.exe rodando resources\node\daemon) para poder trocar os arquivos.
function StopQuadro(): Boolean;
var
  Code: Integer;
  Ps: String;
begin
  // Electron's helper processes can take seconds to really exit after being killed; Restart Manager then still
  // sees them and a silent install aborts. Repeat until none is left (at most ~15 s).
  Ps := '-NoProfile -ExecutionPolicy Bypass -Command "' +
    '$end = (Get-Date).AddSeconds(15); do { ' +
    '$app = @(Get-Process -Name Quadro -ErrorAction SilentlyContinue); ' +
    '$daemon = @(Get-CimInstance Win32_Process -Filter \"Name=''node.exe''\" | ' +
    'Where-Object { $_.CommandLine -like ''*\Quadro\resources\node\daemon*'' }); ' +
    '$app | Stop-Process -Force -ErrorAction SilentlyContinue; ' +
    '$daemon | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }; ' +
    'if ($app.Count + $daemon.Count -gt 0) { Start-Sleep -Milliseconds 500 } ' +
    '} while (($app.Count + $daemon.Count -gt 0) -and ((Get-Date) -lt $end))"';
  Result := Exec('powershell.exe', Ps, '', SW_HIDE, ewWaitUntilTerminated, Code);
end;

function ShouldRelaunch(): Boolean;
begin
  Result := ExpandConstant('{param:RELAUNCH|0}') = '1';
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  Result := '';
  if not StopQuadro() then
    Result := CustomMessage('StopFailed');
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var
  DataDir: String;
begin
  if CurUninstallStep = usUninstall then
    StopQuadro()
  else if CurUninstallStep = usPostUninstall then
  begin
    DataDir := ExpandConstant('{userappdata}\Quadro');
    if DirExists(DataDir) and (not UninstallSilent) then
      if MsgBox(FmtMessage(CustomMessage('DeleteData'), [DataDir]), mbConfirmation, MB_YESNO or MB_DEFBUTTON2) = IDYES then
        DelTree(DataDir, True, True, True);
  end;
end;
