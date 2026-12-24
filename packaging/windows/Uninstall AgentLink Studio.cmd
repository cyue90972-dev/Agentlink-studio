@echo off
rem Remove AgentLink Studio (keeps user data unless -PurgeData is passed).
setlocal
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0Uninstall-AgentLinkStudio.ps1" %*
if errorlevel 1 pause
