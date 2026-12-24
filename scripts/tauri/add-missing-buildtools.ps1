#Requires -RunAsAdministrator
# Adds the recommended VCTools components (MSVC x64 compiler + Windows SDK) to
# an already-installed Build Tools instance. Used after the base workload only
# selected required components.
$ErrorActionPreference = 'Continue'
$statusFile = Join-Path $PSScriptRoot 'buildtools-add-status.txt'
$stdout = Join-Path $PSScriptRoot 'buildtools-add.out.log'
$stderr = Join-Path $PSScriptRoot 'buildtools-add.err.log'
try {
  $setup = 'C:\Program Files (x86)\Microsoft Visual Studio\Installer\setup.exe'
  $installPath = 'C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools'
  if (-not (Test-Path -LiteralPath $setup)) { throw "VS Installer not found: $setup" }
  if (-not (Test-Path -LiteralPath $installPath)) { throw "Build Tools instance not found: $installPath" }
  "starting $(Get-Date -Format o)" | Set-Content -LiteralPath $statusFile
  $argLine = 'modify --installPath "' + $installPath + '" --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended --quiet --norestart'
  "args=$argLine" | Add-Content -LiteralPath $statusFile
  $proc = Start-Process -FilePath $setup -ArgumentList $argLine -PassThru -Wait -WindowStyle Hidden -RedirectStandardOutput $stdout -RedirectStandardError $stderr
  "exit=$($proc.ExitCode) done=$(Get-Date -Format o)" | Add-Content -LiteralPath $statusFile
  exit $proc.ExitCode
} catch {
  "ERROR: $($_.Exception.Message)" | Add-Content -LiteralPath $statusFile
  exit 1
}
