@echo off
rem AgentLink Studio with a visible console, for troubleshooting.
setlocal
cd /d "%~dp0"
if not exist "%~dp0node.exe" (
  echo node.exe not found next to this launcher.
  pause
  exit /b 1
)
"%~dp0node.exe" "%~dp0scripts\start-studio.mjs" %*
if errorlevel 1 pause
