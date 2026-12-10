# Sobe o Vocalis Call: banco demo + servidor + simulador em outra janela.
# Uso:  .\run.ps1            (painel em http://127.0.0.1:8787)
#       .\run.ps1 -Speed 8   (simulador rapido)

param(
  [int]$Port = 8787,
  [double]$Speed = 4,
  [switch]$NoSim
)

$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

Write-Host "Vocalis Call" -ForegroundColor Green
if (-not (Test-Path "data\ligzap.db")) {
  Write-Host "criando dados de demonstracao..." -ForegroundColor DarkGray
  py seed.py
}

if (-not $NoSim) {
  Write-Host "abrindo worker simulado..." -ForegroundColor DarkGray
  Start-Process py -ArgumentList "tools\sim_worker.py","--speed",$Speed -WindowStyle Minimized
}

Write-Host "painel: http://127.0.0.1:$Port/  (demo@vocalis.app / demo123)" -ForegroundColor Cyan
py server.py $Port
