import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execGitWithShellPath } from "../../../lib/trpc/routers/workspaces/utils/git-client";
import { startAutopilotInput } from "../../../shared/autopilot";
import type {
	EnsembleGroup,
	EnsembleObservation,
	EnsembleSession,
} from "../../../shared/ensemble";
import { reviewFiles } from "./autopilot-checkout";
import { createAutopilotLauncher } from "./autopilot-launcher";
import { EnsembleEngine } from "./engine";

test.each([
	false,
	true,
])("launch to reviewed checkout with simulated agents, including recovery from setup failure %p", async (failOnce) => {
	const root = await mkdtemp(join(tmpdir(), "gs-autopilot-launch-"));
	const repo = join(root, "source");
	const sessions: EnsembleSession[] = [],
		states = new Map<string, EnsembleObservation>();
	const prompts: string[] = [];
	let disk: EnsembleGroup[] = [],
		fail = failOnce;
	const engine = new EnsembleEngine(
		{
			load: () => disk,
			save: (groups) => {
				disk = structuredClone(groups);
			},
		},
		{
			list: async () => sessions,
			inspect: async (m) =>
				states.get(m.key) ?? {
					status: "idle",
					conversationId: m.conversationId,
				},
			send: async (m, text) => {
				prompts.push(text);
				let actions: unknown[];
				if (prompts.length === 1)
					actions = [
						{
							type: "send",
							to: "m2",
							text: "Fix the fixture and publish the result.",
						},
					];
				else if (m.id === "m2") {
					await writeFile(join(m.cwd, "sample.txt"), "working");
					actions = [
						{
							type: "artifact",
							id: "fix",
							title: "Fix fixture",
							body: "Corrected the sample file.",
						},
						{ type: "send", to: "m1", text: "Please verify the result." },
					];
				} else {
					expect(await readFile(join(m.cwd, "sample.txt"), "utf8")).toBe(
						"working",
					);
					actions = [
						{
							type: "review",
							artifactId: "fix",
							version: 1,
							verdict: "pass",
							verification: "Read back the corrected file.",
							text: "Checked the checkout.",
						},
						{
							type: "complete",
							artifactId: "fix",
							outcome: "fixed",
							text: "Verified the fixture.",
						},
					];
				}
				states.set(m.key, {
					status: "idle",
					conversationId: m.conversationId,
					response: {
						successful: true,
						text: `\`\`\`ensemble\n${JSON.stringify({ summary: "Fixture result", actions })}\n\`\`\``,
					},
				});
			},
			interrupt: async () => {},
		},
	);
	const start = createAutopilotLauncher({
		directory: join(root, "checkouts"),
		engine: () => engine,
		workspace: (id) => (id === "selected" ? { id, cwd: repo } : undefined),
		open: async (provider, workspaceId, cwd, key) => {
			if (provider === "codex" && fail) throw new Error("Test sign-in needed");
			const s: EnsembleSession = {
				provider,
				workspaceId,
				cwd,
				key,
				conversationId: randomUUID(),
				title: provider,
				role: "Contributor",
				status: "idle",
			};
			sessions.push(s);
			return s;
		},
		close: async (_p, key) => {
			const idx = sessions.findIndex((s) => s.key === key);
			if (idx >= 0) sessions.splice(idx, 1);
		},
	});
	const input = startAutopilotInput.parse({
		requestId: randomUUID(),
		goal: "Fix a reproducible fixture problem.",
		workspaceId: "selected",
		coordinator: "claude",
		workers: ["codex"],
		hours: 1,
		maxFixes: 1,
	});
	try {
		await mkdir(repo);
		await execGitWithShellPath(["init", "-b", "main"], { cwd: repo });
		await execGitWithShellPath(
			[
				"-c",
				"user.name=Fixture",
				"-c",
				"user.email=f@example.test",
				"-c",
				"commit.gpgsign=false",
				"commit",
				"--allow-empty",
				"-m",
				"initial",
			],
			{ cwd: repo },
		);
		if (fail) {
			await expect(start(input)).rejects.toThrow("sign-in");
			expect(sessions).toHaveLength(0);
			expect(engine.list()).toHaveLength(0);
			expect(
				(
					await execGitWithShellPath(["branch", "--list", "overnight/*"], {
						cwd: repo,
					})
				).stdout.trim(),
			).toBe("");
			fail = false;
		}
		const [id, duplicate] = await Promise.all([start(input), start(input)]);
		expect(id).toBe(duplicate);
		expect(sessions).toHaveLength(2);
		for (
			let step = 0;
			step < 15 && engine.get(id).status === "running";
			step++
		) {
			await engine.pump();
			await new Promise((r) => setTimeout(r, 5));
		}
		const result = engine.get(id);
		expect(result.status).toBe("completed");
		expect(result.autopilot?.rounds[0].verification).toBe(
			"Read back the corrected file.",
		);
		expect(prompts).toHaveLength(3);
		const examples = prompts[0]
			.split("\n")
			.filter((line) => line.startsWith('{"type":'))
			.map((line) => JSON.parse(line));
		expect(examples.find((a) => a.type === "review")).toMatchObject({
			verdict: "pass",
			verification: expect.any(String),
		});
		expect(examples.find((a) => a.type === "complete")?.outcome).toBe("fixed");
		if (!result.autopilot) throw new Error("Missing review checkout");
		expect(await reviewFiles(result.autopilot)).toEqual(["sample.txt"]);
		expect(
			(await execGitWithShellPath(["status", "--porcelain"], { cwd: repo }))
				.stdout,
		).toBe("");
		expect(await start(input)).toBe(id);
		expect(engine.list()).toHaveLength(1);
	} finally {
		engine.dispose();
		await rm(root, { recursive: true, force: true });
	}
}, 20_000);
