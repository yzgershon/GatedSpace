import { accessSync, constants, statSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, posix } from "node:path";
import type { SetupAgent } from "../../shared/agent-install";
import { runSetupProcess } from "./setup-process";

const installers = {
	codex: "https://chatgpt.com/codex/install.sh",
	claude: "https://claude.ai/install.sh",
} as const;

function isExecutable(file: string): boolean {
	try {
		accessSync(file, constants.X_OK);
		return statSync(file).isFile();
	} catch {
		return false;
	}
}

// Finder has a minimal PATH. Prefer the user's existing tools, skip managed
// interactive wrappers, and see a new native install without a relaunch.
export function findMacAgent(
	agent: SetupAgent,
	path = process.env.PATH ?? "",
	home = homedir(),
	executable = isExecutable,
) {
	const dirs = new Set([
		...path.split(":"),
		posix.join(home, ".local", "bin"),
		"/opt/homebrew/bin",
		"/usr/local/bin",
	]);
	const managedHome = process.env.SUPERSET_HOME_DIR;
	for (const dir of dirs) {
		if (!posix.isAbsolute(dir)) continue;
		const file = posix.join(dir, agent);
		if (managedHome && file === posix.join(managedHome, "bin", agent)) continue;
		if (/\/\.superset(?:-[^/]+)?\/bin\//.test(file)) continue;
		if (executable(file)) return file;
	}
	return undefined;
}

// Only called from an explicit install action. Use a private temp directory
// and finish the HTTPS download before starting the provider's installer.
export async function installMacAgent(
	agent: SetupAgent,
	signal: AbortSignal,
	run = runSetupProcess,
) {
	signal.throwIfAborted();
	const dir = await mkdtemp(join(tmpdir(), "gatedspace-agent-"));
	const script = join(dir, "install.sh");
	try {
		await run(
			"/usr/bin/curl",
			[
				"--disable",
				"--fail",
				"--silent",
				"--show-error",
				"--location",
				"--proto",
				"=https",
				"--proto-redir",
				"=https",
				"--connect-timeout",
				"15",
				"--output",
				script,
				installers[agent],
			],
			{ signal, timeout: 60_000 },
		);
		signal.throwIfAborted();
		const env: NodeJS.ProcessEnv = {
			HOME: homedir(),
			PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
			SHELL: process.env.SHELL ?? "/bin/zsh",
			TMPDIR: tmpdir(),
			...(agent === "codex" ? { CODEX_NON_INTERACTIVE: "1" } : {}),
		};
		await run(agent === "codex" ? "/bin/sh" : "/bin/bash", [script], {
			env,
			signal,
			timeout: 600_000,
		});
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}
