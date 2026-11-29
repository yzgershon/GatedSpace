import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GEMINI_TERMINAL, upgradeGeminiPreset } from "./gemini-terminal";
import { ensureGeminiTerminalLauncher } from "./gemini-terminal-runtime";

test("the interactive launcher selects account authentication using the Antigravity CLI settings schema", () => {
	const dir = mkdtempSync(join(tmpdir(), "gemini terminal "));
	try {
		ensureGeminiTerminalLauncher(dir);
		const settings = JSON.parse(
			readFileSync(join(dir, "gemini-google-account.json"), "utf8"),
		);
		expect(settings).toEqual({ modelProvider: "" });
		const script = readFileSync(
			join(
				dir,
				process.platform === "win32"
					? `${GEMINI_TERMINAL}.cmd`
					: GEMINI_TERMINAL,
			),
			"utf8",
		);
		expect(script).toContain("gemini-google-account.json");
		expect(script).toContain("GEMINI_API_KEY");
		expect(script).toContain("AGY_ADC_AUTH");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
test("legacy migration preserves the preset identity and leaves a custom prompt command alone", () => {
	const stock = {
		id: "old-gemini",
		presetId: "gemini",
		command: "gemini",
		args: ["--approval-mode=auto_edit"],
		promptArgs: [],
		env: {},
		label: "My Gemini",
	};
	expect(upgradeGeminiPreset(stock)).toEqual({
		...stock,
		command: GEMINI_TERMINAL,
		args: [],
		promptArgs: ["-i"],
	});
	const custom = { ...stock, promptArgs: ["-p", "custom"] };
	expect(upgradeGeminiPreset(custom)).toBe(custom);
});
