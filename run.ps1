# Carga .env y corre k6 (Windows PowerShell)
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot

# Preferir k6 del PATH; si no, el zip en %USERPROFILE%\bin\k6
$k6 = Get-Command k6 -ErrorAction SilentlyContinue
if ($k6) {
  $k6Exe = $k6.Source
} else {
  $local = Get-ChildItem -Path "$env:USERPROFILE\bin\k6" -Recurse -Filter k6.exe -ErrorAction SilentlyContinue |
    Select-Object -First 1
  if ($local) {
    $k6Exe = $local.FullName
  } else {
    Write-Host "k6 no está instalado."
    Write-Host "Opcion A: PowerShell como Administrador -> choco install k6"
    Write-Host "Opcion B: descarga MSI desde https://github.com/grafana/k6/releases/latest"
    exit 1
  }
}

if (Test-Path .env) {
  Get-Content .env | ForEach-Object {
    if ($_ -match '^\s*#' -or $_ -match '^\s*$') { return }
    $name, $value = $_ -split '=', 2
    if ($name -and $value) {
      Set-Item -Path "Env:$($name.Trim())" -Value $value.Trim()
    }
  }
}

if (-not $env:FLOPI_TOKEN) {
  Write-Host "Falta FLOPI_TOKEN en .env"
  exit 1
}

Write-Host "Usando: $k6Exe"
& $k6Exe run -e "FLOPI_TOKEN=$env:FLOPI_TOKEN" -e "TOOLBOX_URL=$env:TOOLBOX_URL" form-submit.js
