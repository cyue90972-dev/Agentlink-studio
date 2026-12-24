#Requires -RunAsAdministrator
<#
Installs the Microsoft C++ Build Tools workload required by Tauri on Windows.
Run from an elevated PowerShell (or via Start-Process -Verb RunAs).
Logs are written next to this script.
#>
$ErrorActionPreference = 'Continue'
$statusFile = Join-Path $PSScriptRoot 'buildtools-status.txt'
$stdout = Join-Path $PSScriptRoot 'buildtools-winget.out.log'
$stderr = Join-Path $PSScriptRoot 'buildtools-winget.err.log'
try {
  $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
  $principal = New-Object Security.Principal.WindowsPrincipal($identity)
  if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    'ERROR: this script must run elevated.' | Set-Content -LiteralPath $statusFile
    exit 1
  }
  "starting $(Get-Date -Format o) user=$($identity.Name)" | Set-Content -LiteralPath $statusFile
  $winget = (Get-Command winget.exe -ErrorAction Stop).Source
  $argLine = 'install --id Microsoft.VisualStudio.2022.BuildTools --exact --accept-package-agreements --accept-source-agreements --silent --disable-interactivity --override "--wait --quiet --norestart --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"'
  "winget=$winget args=$argLine" | Add-Content -LiteralPath $statusFile
  $proc = Start-Process -FilePath $winget -ArgumentList $argLine -PassThru -Wait -WindowStyle Hidden -RedirectStandardOutput $stdout -RedirectStandardError $stderr
  "exit=$($proc.ExitCode) done=$(Get-Date -Format o)" | Add-Content -LiteralPath $statusFile
  exit $proc.ExitCode
} catch {
  "ERROR: $($_.Exception.Message)" | Add-Content -LiteralPath $statusFile
  exit 1
}
