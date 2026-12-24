[CmdletBinding()]
param(
  [string]$InstallDir = (Join-Path $env:LOCALAPPDATA 'Programs\AgentLink Studio'),
  [string]$DesktopDir = [Environment]::GetFolderPath('Desktop'),
  [string]$StartMenuDir = (Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'),
  [switch]$PurgeData,
  [switch]$NoRegistry,
  [switch]$Quiet
)

$ErrorActionPreference = 'Continue'
$installDirFull = [System.IO.Path]::GetFullPath($InstallDir)
$appDest = Join-Path $installDirFull 'app'

# Stop a hidden Node service started from this install directory (best effort).
try {
  $scriptPath = Join-Path $appDest 'scripts\start-studio.mjs'
  $nodeProcesses = Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -and $_.CommandLine.ToLower().Contains($scriptPath.ToLower()) }
  foreach ($proc in $nodeProcesses) { Stop-Process -Id $proc.ProcessId -Force -ErrorAction SilentlyContinue }
  if ($nodeProcesses) { Start-Sleep -Milliseconds 600 }
} catch { }

foreach ($dir in @($DesktopDir, $StartMenuDir)) {
  if ($dir) {
    $link = Join-Path $dir 'AgentLink Studio.lnk'
    if (Test-Path -LiteralPath $link) { Remove-Item -LiteralPath $link -Force -ErrorAction SilentlyContinue }
  }
}
if (-not $NoRegistry) {
  Remove-Item -Path 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\AgentLinkStudio' -Recurse -Force -ErrorAction SilentlyContinue
}

if ($PurgeData) {
  $dataDir = Join-Path $env:APPDATA 'AgentLink Studio'
  if (Test-Path -LiteralPath $dataDir) { Remove-Item -LiteralPath $dataDir -Recurse -Force -ErrorAction SilentlyContinue }
  if (-not $Quiet) { Write-Host 'Removed local user data (%APPDATA%\AgentLink Studio).' }
}

Set-Location $env:TEMP
if (Test-Path -LiteralPath $installDirFull) {
  Remove-Item -LiteralPath $installDirFull -Recurse -Force -ErrorAction SilentlyContinue
}
if (Test-Path -LiteralPath $installDirFull) {
  Write-Warning "Some files could not be removed. Close AgentLink Studio (including its Edge window), then run this uninstaller again."
  exit 1
}
if (-not $Quiet) { Write-Host 'AgentLink Studio has been removed. User data was kept (use -PurgeData to remove it).' }
exit 0
