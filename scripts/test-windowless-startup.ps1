$ErrorActionPreference = 'Stop'
# Use a disposable sibling instead of starting services, Docker, or the app.
$root = Join-Path ([IO.Path]::GetTempPath()) ("GS start " + [guid]::NewGuid())
$null = New-Item -ItemType Directory -Path $root
$launcher = Join-Path $root 'start-gatedspace-windowless.vbs'
$test = Join-Path $root 'start-gatedspace-local-stack.ps1'
$result = Join-Path $root 'startup.json'
try {
	Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'start-gatedspace-windowless.vbs') -Destination $launcher
	@'
param([switch]$UseDockerAutoStart,[switch]$LaunchApp,[switch]$RestartAppAfterRecovery)
$ErrorActionPreference='Stop'
Add-Type -Name StartupConsole -Namespace GatedSpace -MemberDefinition @"
[System.Runtime.InteropServices.DllImport("kernel32.dll")] public static extern System.IntPtr GetConsoleWindow();
[System.Runtime.InteropServices.DllImport("user32.dll")] [return: System.Runtime.InteropServices.MarshalAs(System.Runtime.InteropServices.UnmanagedType.Bool)] public static extern bool IsWindowVisible(System.IntPtr handle);
"@
$console = [GatedSpace.StartupConsole]::GetConsoleWindow()
@{ visible = [GatedSpace.StartupConsole]::IsWindowVisible($console)
	flags = ($UseDockerAutoStart -and $LaunchApp -and $RestartAppAfterRecovery)
} | ConvertTo-Json | Set-Content -Encoding UTF8 (Join-Path $PSScriptRoot 'startup.json')
'@ | Set-Content -LiteralPath $test -Encoding UTF8
	$hostExe = Join-Path $env:SystemRoot 'System32\wscript.exe'
	$run = Start-Process -FilePath $hostExe -WindowStyle Hidden -ArgumentList ('//nologo //B "{0}"' -f $launcher) -PassThru -Wait
	if ($run.ExitCode -ne 0) { throw "Windows Script Host returned $($run.ExitCode)." }
	for ($i = 0; $i -lt 100 -and !(Test-Path -LiteralPath $result); $i++) { Start-Sleep -Milliseconds 100 }
	$data = Get-Content -LiteralPath $result -Raw | ConvertFrom-Json
	if ($data.visible -ne $false -or !$data.flags) { throw 'The launcher showed a console or changed the startup switches.' }
	'PASS sign-in launcher starts hidden and preserves all three switches with spaces in its path.'
} finally {
	foreach ($path in @($launcher, $test, $result)) {
		if (Test-Path -LiteralPath $path) { Remove-Item -LiteralPath $path }
	}
	if ((Get-ChildItem -LiteralPath $root -Force | Measure-Object).Count -eq 0) { Remove-Item -LiteralPath $root }
}
