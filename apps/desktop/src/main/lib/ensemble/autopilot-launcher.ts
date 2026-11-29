import { randomUUID } from "node:crypto";
import { realpath } from "node:fs/promises";
import { relative } from "node:path";
import type { StartAutopilotInput } from "../../../shared/autopilot";
import type { EnsembleSession } from "../../../shared/ensemble";
import {
	createReviewCheckout,
	discardUnusedCheckout,
} from "./autopilot-checkout";
import type { EnsembleEngine } from "./engine";

interface LauncherServices {
	directory: string;
	engine(): EnsembleEngine;
	workspace(id: string): { id: string; cwd: string } | undefined;
	open(
		provider: "claude" | "codex",
		workspaceId: string,
		cwd: string,
		key: string,
	): Promise<EnsembleSession>;
	close(provider: "claude" | "codex", key: string): Promise<void>;
}

export function createAutopilotLauncher(services: LauncherServices) {
	const launches = new Map<string, Promise<string>>();
	return (input: StartAutopilotInput): Promise<string> => {
		const active = launches.get(input.requestId);
		if (active) return active;
		const engine = services.engine();
		const existing = engine
			.list()
			.find((group) => group.autopilot?.requestId === input.requestId);
		if (existing) {
			return existing.status === "draft"
				? engine.control(existing.id, "start").then(() => existing.id)
				: Promise.resolve(existing.id);
		}
		const launch = launchAutopilot(input, services, engine).finally(() =>
			launches.delete(input.requestId),
		);
		launches.set(input.requestId, launch);
		return launch;
	};
}

async function launchAutopilot(
	input: StartAutopilotInput,
	services: LauncherServices,
	engine: EnsembleEngine,
) {
	const target = services.workspace(input.workspaceId);
	if (!target) throw new Error("Choose an available local Git workspace.");
	const checkout = await createReviewCheckout(
		target.cwd,
		services.directory,
		input.requestId,
	);
	const opened: { provider: "codex" | "claude"; key: string }[] = [];
	let id: string;
	try {
		const members: EnsembleSession[] = [];
		for (const [index, provider] of [
			input.coordinator,
			...input.workers,
		].entries()) {
			const key = `pane-${randomUUID()}`;
			opened.push({ provider, key });
			const session = await services.open(
				provider,
				target.id,
				checkout.cwd,
				key,
			);
			if (session.status === "error" || session.status === "offline")
				throw new Error(`Connect ${provider} before starting Overnight Mode.`);
			if (relative(await realpath(checkout.cwd), await realpath(session.cwd)))
				throw new Error(
					`${provider} opened outside the review folder. Setup stopped before sending the goal.`,
				);
			const role = index === 0 ? "Coordinator" : `Worker ${index}`;
			members.push({
				...session,
				title: `${role} · ${provider === "codex" ? "Codex" : "Claude"}`,
				role,
			});
		}
		id = await engine.create(
			{
				title: `Overnight Mode · ${input.goal}`.slice(0, 100),
				goal: input.goal,
				criteria:
					"Each fix has a reproducible finding, a focused change, test evidence, and an independent review. Record remaining work.",
				members,
				commanderIndex: 0,
				concurrency: 1,
				maxMessages: Math.min(100, 12 * (input.maxFixes + 1)),
				agreements: ["review", "evidence", "small-changes"],
			},
			{
				requestId: input.requestId,
				workspaceId: target.id,
				branch: checkout.branch,
				baseCommit: checkout.baseCommit,
				worktree: checkout.worktree,
				deadline: Date.now() + input.hours * 3_600_000,
				maxFixes: input.maxFixes,
				recoveries: [],
				rounds: [],
			},
		);
	} catch (error) {
		const closed = await Promise.allSettled(
			opened.map(async ({ provider, key }) => services.close(provider, key)),
		);
		if (closed.some((r) => r.status === "rejected"))
			throw new Error(
				`Setup failed to close a new session. Its review folder is ${checkout.worktree}.`,
				{ cause: error },
			);
		await discardUnusedCheckout(target.cwd, checkout);
		throw error;
	}
	await engine.control(id, "start");
	return id;
}
