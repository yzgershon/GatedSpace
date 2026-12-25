import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { promisify } from "node:util";
import { resolveNativeClaude } from "../claude-session/resolve-native";

// On macOS a signed-in profile normally has no credentials file. Ask the
// same native CLI and config directory that will handle its sessions. Never
// read the Keychain directly or retain the rest of the status response.
async function probe(configDir: string): Promise<boolean> {
	const executable = resolveNativeClaude();
	const env: NodeJS.ProcessEnv = {
		...process.env,
		...executable.env,
		CLAUDE_CONFIG_DIR: configDir,
	};
	delete env.ANTHROPIC_API_KEY;
	delete env.CLAUDE_CODE_OAUTH_TOKEN;
	delete env.ANTHROPIC_AUTH_TOKEN;
	try {
		const { stdout } = await promisify(execFile)(
			executable.command,
			[...executable.args, "auth", "status", "--json"],
			{ env, cwd: homedir(), timeout: 8_000, maxBuffer: 64_000 },
		);
		if (JSON.parse(stdout).loggedIn === true) return true;
	} catch (error) {
		// Only a confirmed signed-out response permits signing in over
		// an existing profile. An unavailable CLI cannot establish that.
		if (
			error &&
			typeof error === "object" &&
			"code" in error &&
			error.code === 1 &&
			"stdout" in error &&
			typeof error.stdout === "string" &&
			JSON.parse(error.stdout).loggedIn === false
		)
			return false;
	}
	throw new Error("Unable to check Claude Code sign-in.");
}

// Profile reads also happen in synchronous, high-frequency renderer polls.
// Coalesce checks and never block Electron's main thread with a subprocess.
export class MacClaudeStatus {
	private readonly entries = new Map<
		string,
		{
			ready: boolean | null;
			checked: number;
			pending?: Promise<void>;
		}
	>();
	constructor(private readonly check = probe) {}
	ready(dir: string) {
		return this.entries.get(dir)?.ready ?? false;
	}
	signedOut(dir: string) {
		return this.entries.get(dir)?.ready === false;
	}
	connected(dir: string) {
		// Replace an older probe so a result from before login cannot undo it.
		this.entries.set(dir, { ready: true, checked: Date.now() });
	}
	async refresh(dir: string, force = false) {
		const entry = this.entries.get(dir) ?? {
			ready: null,
			checked: 0,
			pending: undefined,
		};
		if (entry.pending) return entry.pending;
		if (!force && Date.now() - entry.checked < 30_000) return;
		this.entries.set(dir, entry);
		entry.pending = this.check(dir)
			.then((ready) => {
				entry.ready = ready;
			})
			.catch(() => {
				entry.ready = null;
			})
			.finally(() => {
				entry.checked = Date.now();
				entry.pending = undefined;
			});
		return entry.pending;
	}
}

export const macClaudeStatus = new MacClaudeStatus();
