AgentLink Studio - Windows distribution
=======================================

This package is self-contained: it includes a Windows x64 Node.js runtime and
needs no administrator rights for installation.

QUICK START (portable)
  Double-click:  app\Start AgentLink Studio.vbs
  (The .vbs starts the local service without a console window and opens the
  AgentLink Studio Edge app window.)

INSTALL FOR THE CURRENT USER
  Double-click:  Install AgentLink Studio.cmd
  It copies the app to %LOCALAPPDATA%\Programs\AgentLink Studio,
  creates Desktop and Start Menu shortcuts, and registers an Uninstall entry
  under Windows Settings > Apps (HKCU; no admin rights needed).

UNINSTALL
  Settings > Apps > AgentLink Studio, or the "Uninstall AgentLink Studio.cmd"
  copied into the install directory. By default user data in
  %APPDATA%\AgentLink Studio is kept. Pass -PurgeData to the PowerShell
  uninstaller if you also want to delete data, saved logins, and workspaces.

REQUIREMENTS
  - Windows 10/11 x64
  - Microsoft Edge (for the app window)
  - Git for Windows (needed for project repos and Git checks)
  - A local Harness: DSH Desktop with Agent Bridge, or an installed/logged-in
    Codex CLI / Gemini CLI / Qwen Code / Kimi Code. See docs\harness-adapters.md.
  - Node.js is bundled in app\node.exe.

FIRST CHECK
  From a terminal in app\:
    node.exe scripts\studio-doctor.mjs
  (or run "Start AgentLink Studio (debug).cmd" to see startup logs)

NOTES
  - This installer is not code-signed. Windows SmartScreen may show a warning.
  - The app starts a local-only service on 127.0.0.1:8790 (auto-selects next
    port if busy); it does not open a firewall rule.
  - Remote collaboration currently uses a Hub URL configured in Settings.
    Public HTTPS deployment is not included yet; keep Hub on a trusted LAN.
  - Debug / dev tooling and tests are not included in this runtime package.
  - License: MIT (see app\LICENSE). Node.js is MIT; see app\THIRD-PARTY-NOTICES.md.
