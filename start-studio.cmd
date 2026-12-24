@echo off
rem AgentLink Studio — desktop launcher for this Windows development checkout.
rem UI runs in a dedicated Edge app window; local service listens on 127.0.0.1 only.
setlocal
cd /d "%~dp0"
set "ELECTRON_RUN_AS_NODE="
set "CHROME_CRASHPAD_PIPE_NAME="
if not exist "node_modules" (
  echo Dependencies are missing. Run: npm install
  pause
  exit /b 1
)
node "scripts\start-studio.mjs" %*
if errorlevel 1 pause
