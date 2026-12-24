Option Explicit

' AgentLink Studio hidden launcher.
' Starts the bundled Node runtime without a console window. Use
' "Start AgentLink Studio (debug).cmd" if you need to see startup logs.
Dim fso, shell, base, nodeExe, entry

Set fso = CreateObject("Scripting.FileSystemObject")
base = fso.GetParentFolderName(WScript.ScriptFullName)
nodeExe = base & "\node.exe"
entry = base & "\scripts\start-studio.mjs"

If Not fso.FileExists(nodeExe) Then
  MsgBox "AgentLink Studio is incomplete: node.exe was not found.", 16, "AgentLink Studio"
  WScript.Quit 1
End If
If Not fso.FileExists(entry) Then
  MsgBox "AgentLink Studio is incomplete: scripts\start-studio.mjs was not found.", 16, "AgentLink Studio"
  WScript.Quit 1
End If

Set shell = CreateObject("WScript.Shell")
shell.CurrentDirectory = base
shell.Run """" & nodeExe & """ """ & entry & """", 0, False
