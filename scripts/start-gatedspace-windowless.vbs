Option Explicit
' Explorer can allocate a console before powershell.exe processes -WindowStyle.
' Start the existing sign-in script from the Windows GUI script host instead.
Dim shell, fs, launcher, powershell, quote
Set shell = CreateObject("WScript.Shell")
Set fs = CreateObject("Scripting.FileSystemObject")
quote = Chr(34)
launcher = fs.BuildPath(fs.GetParentFolderName(WScript.ScriptFullName), "start-gatedspace-local-stack.ps1")
If Not fs.FileExists(launcher) Then WScript.Quit 2
powershell = shell.ExpandEnvironmentStrings("%SystemRoot%") & "\System32\WindowsPowerShell\v1.0\powershell.exe"
shell.Run quote & powershell & quote & " -NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File " & quote & launcher & quote & " -UseDockerAutoStart -LaunchApp -RestartAppAfterRecovery", 0, False
