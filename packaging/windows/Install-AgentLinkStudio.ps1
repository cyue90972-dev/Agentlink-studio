[CmdletBinding()]
param(
  [string]$InstallDir = (Join-Path $env:LOCALAPPDATA 'Programs\AgentLink Studio'),
  [string]$DesktopDir = [Environment]::GetFolderPath('Desktop'),
  [string]$StartMenuDir = (Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'),
  [switch]$NoShortcuts,
  [switch]$NoRegistry,
  [switch]$Quiet
)

$ErrorActionPreference = 'Stop'
function Write-Step([string]$Message) { if (-not $Quiet) { Write-Host $Message } }
function New-Shortcut([string]$Directory, [string]$AppDir, [string]$AppVersion) {
  if (-not (Test-Path -LiteralPath $Directory)) { New-Item -ItemType Directory -Path $Directory -Force | Out-Null }
  $wsh = New-Object -ComObject WScript.Shell
  $shortcut = $wsh.CreateShortcut((Join-Path $Directory 'AgentLink Studio.lnk'))
  $shortcut.TargetPath = (Join-Path $env:SystemRoot 'System32\wscript.exe')
  $shortcut.Arguments = '"' + (Join-Path $AppDir 'Start AgentLink Studio.vbs') + '"'
  $shortcut.WorkingDirectory = $AppDir
  $shortcut.Description = "AgentLink Studio $AppVersion"
  $icon = Join-Path $AppDir 'studio\assets\icon.ico'
  if (Test-Path -LiteralPath $icon) { $shortcut.IconLocation = $icon + ',0' }
  $shortcut.Save()
}

$source = Join-Path $PSScriptRoot 'app'
if (-not (Test-Path -LiteralPath $source -PathType Container)) {
  throw "Installer payload not found next to this script: $source"
}
$installDirFull = [System.IO.Path]::GetFullPath($InstallDir)
$appDest = Join-Path $installDirFull 'app'

Write-Step "Installing AgentLink Studio to: $installDirFull"
if (-not (Test-Path -LiteralPath $installDirFull)) { New-Item -ItemType Directory -Path $installDirFull -Force | Out-Null }
if (Test-Path -LiteralPath $appDest) { Remove-Item -LiteralPath $appDest -Recurse -Force }
Copy-Item -LiteralPath $source -Destination $appDest -Recurse -Force
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'Uninstall-AgentLinkStudio.ps1') -Destination (Join-Path $installDirFull 'Uninstall-AgentLinkStudio.ps1') -Force
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'Uninstall AgentLink Studio.cmd') -Destination (Join-Path $installDirFull 'Uninstall AgentLink Studio.cmd') -Force

$version = '0.0.0'
$versionFile = Join-Path $appDest 'VERSION.txt'
if (Test-Path -LiteralPath $versionFile) { $version = (Get-Content -LiteralPath $versionFile -Raw).Trim() }

if (-not $NoShortcuts) {
  New-Shortcut -Directory $DesktopDir -AppDir $appDest -AppVersion $version
  New-Shortcut -Directory $StartMenuDir -AppDir $appDest -AppVersion $version
  Write-Step 'Created Desktop and Start Menu shortcuts.'
}

if (-not $NoRegistry) {
  $uninstallScript = Join-Path $installDirFull 'Uninstall-AgentLinkStudio.ps1'
  $uninstallString = 'powershell.exe -NoProfile -ExecutionPolicy Bypass -File "' + $uninstallScript + '" -InstallDir "' + $installDirFull + '" -Quiet'
  $regPath = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\AgentLinkStudio'
  New-Item -Path $regPath -Force | Out-Null
  $stringValues = @{
    DisplayName = 'AgentLink Studio'
    DisplayVersion = $version
    Publisher = 'AgentLink'
    InstallLocation = $installDirFull
    UninstallString = $uninstallString
    DisplayIcon = (Join-Path $appDest 'studio\assets\icon.ico')
    InstallDate = (Get-Date -Format 'yyyyMMdd')
  }
  foreach ($entry in $stringValues.GetEnumerator()) {
    New-ItemProperty -Path $regPath -Name $entry.Key -Value $entry.Value -PropertyType String -Force | Out-Null
  }
  New-ItemProperty -Path $regPath -Name 'NoModify' -Value 1 -PropertyType DWord -Force | Out-Null
  New-ItemProperty -Path $regPath -Name 'NoRepair' -Value 1 -PropertyType DWord -Force | Out-Null
  Write-Step 'Registered in Windows Settings > Apps (current user).'
}

Write-Host "AgentLink Studio $version installed."
if (-not $NoShortcuts) { Write-Host 'Start it from the Desktop or Start Menu shortcut "AgentLink Studio".' }
Write-Host 'Requirements: Microsoft Edge; Git; at least one local Harness (see docs\harness-adapters.md).'
Write-Host ('To check the environment: "' + (Join-Path $appDest 'node.exe') + '" "' + (Join-Path $appDest 'scripts\studio-doctor.mjs') + '"')
