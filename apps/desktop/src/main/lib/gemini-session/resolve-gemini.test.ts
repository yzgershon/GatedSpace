import { expect, test } from "bun:test";
import { join, resolve } from "node:path";
import { resolveGemini } from "./resolve-gemini";

test("finds Google's native binary before PATH even when Electron predates the install", () => {
	const installDir = resolve("user", "Local", "agy", "bin");
	const old = resolve("legacy-npm");
	const command = join(installDir, "agy.exe");
	const exists = (file: string) =>
		[command, join(old, "gemini.cmd"), join(old, "agy.exe")].includes(file);
	expect(
		resolveGemini({ isWindows: true, installDir, pathDirs: [old], exists }),
	).toEqual({ command, args: ["acp"] });
});
test("solely the old API-key CLI or a relative search path cannot start a native pane", () => {
	expect(
		resolveGemini({
			isWindows: true,
			installDir: resolve("missing"),
			pathDirs: [resolve("old"), "."],
			exists: (p) => p.endsWith("gemini.exe") || p === ".\\agy.exe",
		}),
	).toBeNull();
});
test("uses the POSIX Antigravity executable directly", () => {
	const bin = resolve("programs", "bin");
	expect(
		resolveGemini({
			isWindows: false,
			installDir: resolve("missing"),
			pathDirs: [bin],
			exists: (p) => p === join(bin, "agy"),
		}),
	).toEqual({ command: join(bin, "agy"), args: ["acp"] });
});
