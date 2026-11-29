import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { GEMINI_CLI_GUIDE, GEMINI_TERMINAL } from "./gemini-terminal";

// The file argument to --settings survives cmd, Windows PowerShell and POSIX
// quoting. The CLI schema uses an empty modelProvider for account sign-in.
export function ensureGeminiTerminalLauncher(bin: string): void {
	mkdirSync(bin, { recursive: true });
	const config = "gemini-google-account.json";
	const files: Array<[string, string]> = [
		[config, JSON.stringify({ modelProvider: "" })],
		[
			GEMINI_TERMINAL,
			[
				"#!/bin/sh",
				"unset GEMINI_API_KEY GOOGLE_API_KEY GOOGLE_GENAI_USE_VERTEXAI AGY_ADC_AUTH GOOGLE_GEMINI_BASE_URL",
				'bin=$(dirname "$0")',
				"if command -v agy >/dev/null 2>&1; then agy=agy",
				'elif [ -x "$HOME/.local/bin/agy" ]; then agy="$HOME/.local/bin/agy"',
				'elif [ -n "$LOCALAPPDATA" ] && [ -x "$LOCALAPPDATA/agy/bin/agy.exe" ]; then agy="$LOCALAPPDATA/agy/bin/agy.exe"',
				`else echo 'Install Google Antigravity CLI: ${GEMINI_CLI_GUIDE}' >&2; exit 127; fi`,
				`exec "$agy" --settings "$bin/${config}" "$@"`,
				"",
			].join("\n"),
		],
	];
	if (process.platform === "win32")
		files.push([
			`${GEMINI_TERMINAL}.cmd`,
			[
				"@echo off",
				"setlocal",
				'set "GEMINI_API_KEY="',
				'set "GOOGLE_API_KEY="',
				'set "GOOGLE_GENAI_USE_VERTEXAI="',
				'set "AGY_ADC_AUTH="',
				'set "GOOGLE_GEMINI_BASE_URL="',
				'set "AGY=%LOCALAPPDATA%\\agy\\bin\\agy.exe"',
				'if exist "%AGY%" goto launch',
				'for %%I in (agy.exe) do set "AGY=%%~$PATH:I"',
				"if defined AGY goto launch",
				`echo Install Google Antigravity CLI: ${GEMINI_CLI_GUIDE} 1>&2`,
				"exit /b 127",
				":launch",
				`"%AGY%" --settings "%~dp0${config}" %*`,
				"exit /b %errorlevel%",
				"",
			].join("\r\n"),
		]);
	for (const [name, content] of files) {
		const path = join(bin, name);
		if (!existsSync(path) || readFileSync(path, "utf8") !== content)
			writeFileSync(path, content, { mode: name === config ? 0o644 : 0o755 });
	}
}
