import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
	mkdir,
	mkdtemp,
	readFile,
	rm,
	stat,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execGitWithShellPath } from "../../../lib/trpc/routers/workspaces/utils/git-client";
import {
	createReviewCheckout,
	discardUnusedCheckout,
	reviewFiles,
} from "./autopilot-checkout";

test("review uses committed HEAD, preserves dirty work, and reports committed and untracked changes", async () => {
	const root = await mkdtemp(join(tmpdir(), "gs-autopilot-git-"));
	const repo = join(root, "source repo");
	const source = join(repo, "client");
	const exec = (cwd: string, args: string[]) =>
		execGitWithShellPath(args, { cwd, windowsHide: true });
	const commit = [
		"-c",
		"user.name=Fixture",
		"-c",
		"user.email=fixture@example.test",
		"-c",
		"commit.gpgsign=false",
		"commit",
		"-m",
		"fixture",
	];
	try {
		await mkdir(source, { recursive: true });
		await exec(repo, ["init", "-b", "main"]);
		await writeFile(join(source, "entry.txt"), "base");
		await exec(repo, ["add", "--", "client/entry.txt"]);
		await exec(repo, commit);
		await writeFile(join(source, "entry.txt"), "private draft");
		const checkout = await createReviewCheckout(
			source,
			join(root, "review"),
			randomUUID(),
		);
		expect(await readFile(join(checkout.cwd, "entry.txt"), "utf8")).toBe(
			"base",
		);
		expect(
			(await exec(checkout.cwd, ["branch", "--show-current"])).stdout.trim(),
		).toBe(checkout.branch);
		await writeFile(join(checkout.cwd, "entry.txt"), "reviewed");
		await exec(checkout.cwd, ["add", "--", "entry.txt"]);
		await exec(checkout.cwd, commit);
		await writeFile(join(checkout.cwd, "new file.ts"), "export {};");
		expect(await reviewFiles(checkout)).toEqual([
			"client/entry.txt",
			"client/new file.ts",
		]);
		expect(await readFile(join(source, "entry.txt"), "utf8")).toBe(
			"private draft",
		);
		expect((await exec(repo, ["branch", "--show-current"])).stdout.trim()).toBe(
			"main",
		);
		await expect(discardUnusedCheckout(source, checkout)).rejects.toThrow(
			"left work to review",
		);
		const empty = await createReviewCheckout(
			source,
			join(root, "review"),
			randomUUID(),
		);
		await discardUnusedCheckout(source, empty);
		await expect(stat(empty.worktree)).rejects.toThrow();
		expect(
			(await exec(repo, ["branch", "--list", empty.branch])).stdout.trim(),
		).toBe("");
	} finally {
		await rm(root, { recursive: true, force: true });
	}
}, 20_000);
