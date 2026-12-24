import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { getStrictShellEnvironment } from "../../../../terminal/clean-shell-env";

const execFileAsync = promisify(execFile);

export interface ExecGhOptions {
	cwd?: string;
	timeout?: number;
}

/**
 * Shell to `gh`. Relies on the user's existing `gh auth login` rather than
 * the git credential manager, matching V1. Returns parsed JSON when stdout
 * is JSON, else the trimmed string. Throws on non-zero exit so callers can
 * fall back.
 */
export type ExecGh = (
	args: string[],
	options?: ExecGhOptions,
) => Promise<unknown>;

export const execGh: ExecGh = async (args, options) => {
	// A login-shell probe is POSIX-only. On Windows, inherit the same
	// environment as the host instead of opening a console to run "command env".
	const env =
		process.platform === "win32"
			? process.env
			: await getStrictShellEnvironment().catch(() => process.env);
	const { stdout } = await execFileAsync("gh", args, {
		windowsHide: true,
		encoding: "utf8",
		timeout: options?.timeout ?? 10_000,
		cwd: options?.cwd,
		env,
	});
	const trimmed = stdout.trim();
	if (!trimmed) return {};
	try {
		return JSON.parse(trimmed);
	} catch {
		return trimmed;
	}
};
