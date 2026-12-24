[CmdletBinding()]
param(
	[string]$RepoRoot = ""
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

if ([string]::IsNullOrWhiteSpace($RepoRoot)) {
	$RepoRoot = Split-Path -Parent $PSScriptRoot
}

$launcherScript = Join-Path $RepoRoot "scripts\start-gatedspace-local-stack.ps1"
if (-not (Test-Path -LiteralPath $launcherScript)) {
	throw "GatedSpace launcher was not found at $launcherScript."
}

$windowless = Join-Path $RepoRoot "scripts\start-gatedspace-windowless.vbs"
$hostExe = Join-Path $env:SystemRoot "System32\wscript.exe"
if (!(Test-Path -LiteralPath $windowless -PathType Leaf) -or !(Test-Path -LiteralPath $hostExe -PathType Leaf)) {
	throw "The GatedSpace windowless sign-in launcher or Windows Script Host is missing."
}
$runKey = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run"
$runName = "GatedSpaceLocalStack"
$runCommand = '"{0}" //nologo "{1}"' -f $hostExe, $windowless
if ($runCommand.Length -gt 260) { throw "The GatedSpace startup path is too long for Windows." }

if (!(Test-Path -LiteralPath $runKey)) { New-Item -Path $runKey | Out-Null }
New-ItemProperty -Path $runKey -Name $runName -Value $runCommand -PropertyType String -Force | Out-Null

# Remove only the obsolete task created by earlier versions of this launcher.
if (Get-ScheduledTask -TaskName "GatedSpace Local Stack" -ErrorAction SilentlyContinue) {
	Unregister-ScheduledTask -TaskName "GatedSpace Local Stack" -Confirm:$false
}

[pscustomobject]@{
	StartupMechanism = "Current-user Run key"
	Name = $runName
	Command = (Get-ItemPropertyValue -Path $runKey -Name $runName)
}
