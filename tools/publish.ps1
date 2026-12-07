# Gera artifacts\Quadro-Setup.exe: testes -> pacote -> instalador (Inno Setup 6).
# Uso: pwsh tools\publish.ps1 [-SkipTests]
param([switch]$SkipTests)
$ErrorActionPreference = 'Stop'
Set-Location (Split-Path $PSScriptRoot -Parent)
$version = (Get-Content package.json -Raw | ConvertFrom-Json).version
$iscc = Join-Path $env:LOCALAPPDATA 'Programs\Inno Setup 6\ISCC.exe'
if (-not (Test-Path $iscc)) { throw "Inno Setup 6 não encontrado em $iscc" }

if (-not $SkipTests) {
  npm run typecheck; if ($LASTEXITCODE) { throw 'typecheck falhou' }
  npm test;          if ($LASTEXITCODE) { throw 'testes falharam' }
}
npm run package;     if ($LASTEXITCODE) { throw 'package falhou' }
node tools/smoke-package.mjs; if ($LASTEXITCODE) { throw 'smoke do pacote falhou' }
npm run test:e2e;    if ($LASTEXITCODE) { throw 'e2e do pacote falhou' }
& $iscc "/DAppVersion=$version" installer\Quadro.iss; if ($LASTEXITCODE) { throw 'ISCC falhou' }
$setup = Get-Item artifacts\Quadro-Setup.exe
"{0}  {1:N0} MB  sha256 {2}" -f $setup.FullName, ($setup.Length / 1MB), (Get-FileHash $setup.FullName).Hash
