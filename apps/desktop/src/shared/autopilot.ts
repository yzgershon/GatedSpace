import { z } from "zod";

const provider = z.enum(["claude", "codex"]);

export const startAutopilotInput = z.object({
	requestId: z.string().uuid(),
	workspaceId: z.string().min(1),
	goal: z.string().trim().min(5).max(4000),
	coordinator: provider,
	workers: z.array(provider).min(1).max(3),
	hours: z.number().int().min(1).max(12),
	maxFixes: z.number().int().min(1).max(8),
});
export type StartAutopilotInput = z.infer<typeof startAutopilotInput>;

export const autopilotRun = z.object({
	requestId: z.string().uuid(),
	workspaceId: z.string(),
	branch: z.string(),
	baseCommit: z.string(),
	worktree: z.string(),
	deadline: z.number(),
	maxFixes: z.number().int().min(1).max(8),
	rounds: z.array(
		z.object({
			artifactId: z.string(),
			version: z.number(),
			title: z.string(),
			summary: z.string(),
			reviewer: z.string(),
			verification: z.string(),
			outcome: z.enum(["fixed", "no-findings"]),
			at: z.number(),
		}),
	),
	recoveries: z.array(
		z.object({
			messageId: z.string(),
			incidentId: z.string(),
			resetAt: z.number().nullable(),
			attemptedAt: z.number().optional(),
		}),
	),
	endReason: z
		.enum(["fix-limit", "no-findings", "deadline", "stopped", "delivery-limit"])
		.optional(),
});
export type AutopilotRun = z.infer<typeof autopilotRun>;
