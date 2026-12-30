$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $root

# Đọc version từ Cargo.toml
$cargoToml = Get-Content -Raw (Join-Path $root 'Cargo.toml')
if ($cargoToml -match '(?m)^version\s*=\s*"([^"]+)"') {
    $version = $Matches[1]
} else {
    $version = '0.1.0'
}

Write-Host "=== 1. Build mini-surf release (v$version) ===" -ForegroundColor Cyan
cargo build --release
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

# Tìm makensis.exe
$makensis = @(
    (Get-Command makensis -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Source),
    'C:\Program Files (x86)\NSIS\makensis.exe',
    'C:\Program Files\NSIS\makensis.exe',
    (Join-Path $env:LOCALAPPDATA 'tauri\NSIS\makensis.exe')
) | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1

if (-not $makensis) {
    Write-Error 'Khong tim thay makensis.exe. Cai NSIS bang lenh: winget install --id NSIS.NSIS -e'
    exit 1
}

New-Item -ItemType Directory -Force -Path (Join-Path $root 'dist') | Out-Null

Write-Host "=== 2. Dong goi bo cai NSIS ===" -ForegroundColor Cyan
& $makensis "/INPUTCHARSET" "UTF8" "/DAPP_VERSION=$version" (Join-Path $root 'installer\mini-surf.nsi')
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

$outExe = Join-Path $root "dist\Mini-Surf_${version}_x64-setup.exe"
Write-Host ""
Write-Host "Hoan tat bo cai: $outExe" -ForegroundColor Green
Get-Item $outExe | Select-Object FullName, Length, LastWriteTime
