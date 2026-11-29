import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";

export interface GeminiLaunch {
	command: string;
	args: string[];
}

interface ResolveGeminiOptions {
	pathDirs?: string[];
	installDir?: string;
	isWindows?: boolean;
	exists?: (path: string) => boolean;
}

/** Only Antigravity speaks the Google subscription protocol. Prefer Google's
 * native install location, including when Electron predates the PATH update. */
export function resolveGemini(
	options: ResolveGeminiOptions = {},
): GeminiLaunch | null {
	const windows = options.isWindows ?? process.platform === "win32";
	const home = homedir();
	const installDir =
		options.installDir ??
		(windows
			? join(
					process.env.LOCALAPPDATA ?? join(home, "AppData", "Local"),
					"agy",
					"bin",
				)
			: join(home, ".local", "bin"));
	const dirs = [
		installDir,
		...(options.pathDirs ?? (process.env.PATH ?? "").split(delimiter)),
	];
	const exists = options.exists ?? existsSync;
	for (const dir of dirs) {
		if (!dir || !isAbsolute(dir)) continue;
		const command = join(dir, windows ? "agy.exe" : "agy");
		if (exists(command)) return { command, args: ["acp"] };
	}
	return null;
}
