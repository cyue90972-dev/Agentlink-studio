@echo off
rem Per-user installer for AgentLink Studio. No administrator rights required.
setlocal
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0Install-AgentLinkStudio.ps1" %*
if errorlevel 1 pause
