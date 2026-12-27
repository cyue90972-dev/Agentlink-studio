# Pack & Minisign-sign the AgentLink Studio Windows x64 NSIS installer
# and generate dist/updates/latest.json for GitHub Releases + VPS /updates/.
# Never stores or echoes your Minisign private key password.
param(
  [string]$Version = '',
  [string]$GithubRepo = 'cyue90972-dev/Agentlink-studio',
  [string]$KeyPath = (Join-Path $env:USERPROFILE '.tauri\agentlink-prod-updater.key'),
  [string]$TargetDir = (Join-Path $env:TEMP 'agentlink-tauri-build')
)

$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
Set-Location $root

if (-not $Version) {
  $pkgJson = Get-Content (Join-Path $root 'package.json') -Raw | ConvertFrom-Json
  $Version = [string]$pkgJson.version
}

if (-not (Test-Path $KeyPath)) {
  throw "Minisign private key not found at: $KeyPath"
}

# 1. Ensure Medium-integrity NSIS 3.13 toolchain in TEMP
$nsisTemp = Join-Path $env:TEMP 'agentlink-nsis-3.13'
if (-not (Test-Path (Join-Path $nsisTemp 'makensis.exe'))) {
  $nsisSrc = Join-Path $root 'src-tauri\target\nsis-tools\nsis-3.13'
  if (-not (Test-Path $nsisSrc)) {
    throw "NSIS 3.13 toolchain not found in $nsisTemp or $nsisSrc"
  }
  Copy-Item -Recurse -Force $nsisSrc $nsisTemp
}

$env:PATH = (Join-Path $env:USERPROFILE '.cargo\bin') + ';' + $env:PATH
$env:NSIS_PATH = $nsisTemp
$env:CARGO_TARGET_DIR = $TargetDir
$env:TAURI_SIGNING_PRIVATE_KEY = $KeyPath

# 2. Prompt privately for Minisign password (masked, never printed)
$sec = Read-Host -Prompt 'Enter your Minisign private key password (input hidden)' -AsSecureString
$bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec)
try {
  $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = [Runtime.InteropServices.Marshal]::PtrToStringAuto($bstr)
} finally {
  [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
}

try {
  Write-Host "[1/3] Staging runtime & building signed NSIS installer (incremental cache: $TargetDir)..." -ForegroundColor Cyan
  $staleRuntime = Join-Path $TargetDir 'release\runtime'
  if (Test-Path $staleRuntime) { Remove-Item -Recurse -Force $staleRuntime }
  & node scripts/tauri/prepare.mjs
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
  & .\node_modules\.bin\tauri.cmd build --bundles nsis
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

  $bundleDir = Join-Path $TargetDir 'release\bundle\nsis'
  $rawExe = Join-Path $bundleDir "AgentLink Studio_${Version}_x64-setup.exe"
  $rawSig = "${rawExe}.sig"
  if (-not (Test-Path $rawExe) -or -not (Test-Path $rawSig)) {
    throw "Expected signed installer artifacts missing in $bundleDir"
  }

  $distDir = Join-Path $root 'dist'
  $updatesDir = Join-Path $distDir 'updates'
  New-Item -ItemType Directory -Force -Path $distDir, $updatesDir | Out-Null

  $outExeName = "AgentLink-Studio-${Version}-win-x64-tauri-setup.exe"
  $outExe = Join-Path $distDir $outExeName
  $outSig = "${outExe}.sig"
  Copy-Item -Force $rawExe $outExe
  Copy-Item -Force $rawSig $outSig

  Write-Host '[2/3] Computing SHA-256 & generating dist/updates/latest.json...' -ForegroundColor Cyan
  $hash = (Get-FileHash $outExe -Algorithm SHA256).Hash.ToLowerInvariant()
  $bytes = (Get-Item $outExe).Length
  $downloadUrl = "https://github.com/${GithubRepo}/releases/download/v${Version}/${outExeName}"
  $latestJson = Join-Path $updatesDir 'latest.json'

  & node scripts/tauri/make-update-manifest.mjs `
    --version $Version `
    --installer $outExe `
    --signature $outSig `
    --url $downloadUrl `
    --notes "AgentLink Studio ${Version}: Cross-region multi-Agent collaborative workbench with HTTPS Hub & signed auto-updater." `
    --out $latestJson
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

  Write-Host ''
  Write-Host '=====================================================================' -ForegroundColor Green
  Write-Host " SIGNED RELEASE READY: v${Version}" -ForegroundColor Green
  Write-Host '=====================================================================' -ForegroundColor Green
  Write-Host " Installer : $outExe"
  Write-Host " Signature : $outSig"
  Write-Host " Size      : $bytes bytes"
  Write-Host " SHA-256   : $hash"
  Write-Host " Manifest  : $latestJson"
  Write-Host " Upload to : https://github.com/${GithubRepo}/releases/new?tag=v${Version}"
  Write-Host '=====================================================================' -ForegroundColor Green
} finally {
  Remove-Item Env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD -ErrorAction SilentlyContinue
}
