import { access, mkdir } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { execGitWithShellPath } from "../../../lib/trpc/routers/workspaces/utils/git-client";

const git = async (cwd: string, args: string[]) =>
	(
		await execGitWithShellPath(args, {
			cwd,
			windowsHide: true,
			maxBuffer: 8 * 1024 * 1024,
		})
	).stdout;

export interface ReviewCheckout {
	worktree: string;
	cwd: string;
	branch: string;
	baseCommit: string;
}

export async function createReviewCheckout(
	source: string,
	directory: string,
	id: string,
): Promise<ReviewCheckout> {
	let baseCommit: string;
	let prefix: string;
	try {
		baseCommit = (
			await git(source, ["rev-parse", "--verify", "HEAD^{commit}"])
		).trim();
		prefix = (await git(source, ["rev-parse", "--show-prefix"])).trimEnd();
	} catch {
		throw new Error(
			"Choose a Git workspace with at least one commit. Overnight Mode starts its review branch at the current commit.",
		);
	}
	const worktree = join(directory, id);
	const branch = `overnight/${id.slice(0, 13)}`;
	const cwd = resolve(worktree, prefix);
	const scope = relative(worktree, cwd);
	if (isAbsolute(scope) || scope === ".." || scope.startsWith(`..${sep}`))
		throw new Error("Invalid workspace directory.");
	await mkdir(directory, { recursive: true });
	await git(source, [
		"worktree",
		"add",
		"-b",
		branch,
		"--",
		worktree,
		baseCommit,
	]);
	const checkout = { worktree, branch, baseCommit, cwd };
	try {
		await access(cwd);
	} catch {
		await discardUnusedCheckout(source, checkout);
		throw new Error(
			"The selected folder is missing from the current commit. Commit it or choose the repository workspace.",
		);
	}
	return checkout;
}

/** Only used when provisioning failed before the first agent delivery. */
export async function discardUnusedCheckout(
	source: string,
	checkout: ReviewCheckout,
) {
	if (
		(await git(checkout.worktree, ["rev-parse", "HEAD"])).trim() !==
			checkout.baseCommit ||
		(await git(checkout.worktree, ["status", "--porcelain", "--ignored"]))
			.length
	)
		throw new Error(`Setup left work to review in ${checkout.worktree}.`);
	await git(source, ["worktree", "remove", "--", checkout.worktree]);
	await git(source, [
		"update-ref",
		"-d",
		`refs/heads/${checkout.branch}`,
		checkout.baseCommit,
	]);
}

export async function reviewFiles(
	checkout: Pick<ReviewCheckout, "worktree" | "baseCommit">,
) {
	const [tracked, untracked] = await Promise.all([
		git(checkout.worktree, [
			"diff",
			"--name-only",
			"--no-renames",
			"-z",
			checkout.baseCommit,
			"--",
		]),
		git(checkout.worktree, [
			"ls-files",
			"--others",
			"--exclude-standard",
			"-z",
		]),
	]);
	return [
		...new Set(
			[...tracked.split("\0"), ...untracked.split("\0")].filter(Boolean),
		),
	].sort();
}
