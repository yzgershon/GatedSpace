import { observable } from "@trpc/server/observable";
import { claudeSessionManager } from "main/lib/claude-session/session-manager";
import { codexSessionManager as manager } from "main/lib/codex-session/session-manager";
import { enableComputerUse } from "main/lib/computer-use/lifecycle";
import { observeComputerPointer } from "main/lib/computer-use/pointer";
import { computerUseService } from "main/lib/computer-use/service";
import {
	linkedCodexHistory,
	linkedCodexItem,
} from "main/lib/linked-devices/codex-history";
import type { CodexSessionState } from "shared/codex-session/types";
import type { ComputerPointer, ComputerUseState } from "shared/computer-use";
import { COMPUTER_ENABLED_MESSAGE } from "shared/computer-use";
import { chatImageUrlSchema, MAX_CHAT_IMAGES } from "shared/image-attachments";
import { z } from "zod";
import { publicProcedure, router } from "../..";

const keyInput = z.object({ key: z.string().min(1).max(200) });
// Older laptops omit the flag and expect every inline field in the snapshot.
const historyInput = keyInput.extend({ deferDetails: z.boolean().optional() });
const computerPane = keyInput.extend({
	provider: z.enum(["codex", "claude"]).default("codex"),
});
const recoveryInput = keyInput.extend({
	preferences: z
		.object({
			model: z.string().max(200).optional(),
			effort: z.string().max(30).optional(),
			fast: z.boolean().optional(),
			plan: z.boolean().optional(),
			permission: z.enum(["default", "read-only", "full-access"]).optional(),
		})
		.optional(),
});
export const createCodexSessionRouter = () =>
	router({
		continueAfterUsageLimit: publicProcedure
			.input(recoveryInput)
			.mutation(({ input }) => {
				manager.setRecoveryPreferences(input.key, input.preferences);
				return manager.usageRecovery.continue(input.key);
			}),
		autoContinueAfterUsageLimit: publicProcedure
			.input(recoveryInput.extend({ enabled: z.boolean() }))
			.mutation(({ input }) => {
				if (input.enabled)
					manager.setRecoveryPreferences(input.key, input.preferences);
				return manager.usageRecovery.setAutoContinue(input.key, input.enabled);
			}),
		computerState: publicProcedure.query(() => computerUseService.get()),
		computerPointer: publicProcedure.subscription(() =>
			observable<ComputerPointer | null>((emit) =>
				observeComputerPointer((point) => emit.next(point)),
			),
		),
		computerDismissRequest: publicProcedure
			.input(computerPane)
			.mutation(({ input }) =>
				computerUseService.dismissRequest(`${input.provider}:${input.key}`),
			),
		computerEnable: publicProcedure
			.input(computerPane)
			.mutation(async ({ input }) => {
				const claude = input.provider === "claude";
				if (
					claude
						? !claudeSessionManager.isRunning(input.key)
						: !manager.get(input.key)
				)
					throw new Error("Open the session before enabling computer control.");
				const owner = `${input.provider}:${input.key}`;
				const requested = computerUseService.get().request?.owner === owner;
				const state = await enableComputerUse(input.key, input.provider);
				if (requested && state.phase === "ready" && state.owner === owner) {
					try {
						if (claude)
							claudeSessionManager.send(
								input.key,
								COMPUTER_ENABLED_MESSAGE,
								false,
								[],
								false,
								false,
							);
						else await manager.notifyComputerEnabled(input.key);
					} catch {
						computerUseService.release(owner);
						throw new Error(
							"Could not notify this session. Control is off; reconnect the session and try again.",
						);
					}
				}
				return state;
			}),
		computerStop: publicProcedure.mutation(async () => {
			await computerUseService.stop();
			return computerUseService.get();
		}),
		computerStream: publicProcedure.subscription(() =>
			observable<ComputerUseState>((emit) => {
				const listener = (state: ComputerUseState) => emit.next(state);
				computerUseService.on("change", listener);
				emit.next(computerUseService.get());
				return () => {
					computerUseService.off("change", listener);
				};
			}),
		),
		start: publicProcedure
			.input(
				keyInput.extend({
					workspaceId: z.string().optional(),
					cwd: z.string().min(1),
					model: z.string().optional(),
					effort: z.string().optional(),
					resumeSessionId: z.string().optional(),
					forkSession: z.boolean().optional(),
				}),
			)
			.mutation(({ input }) => manager.start(input)),
		models: publicProcedure
			.input(keyInput.optional())
			.query(({ input }) => manager.modelsForSession(input?.key)),
		account: publicProcedure
			.input(keyInput.optional())
			.query(({ input }) => manager.account(input?.key)),
		limits: publicProcedure
			.input(
				z
					.object({ model: z.string().optional(), key: z.string().optional() })
					.optional(),
			)
			.query(({ input }) => manager.limits(input?.model, input?.key)),
		skills: publicProcedure
			.input(z.object({ key: z.string().optional(), cwd: z.string().min(1) }))
			.query(({ input }) => manager.skills(input.cwd)),
		command: publicProcedure
			.input(
				keyInput.extend({
					command: z.enum(["review", "compact"]),
					args: z.string().max(100_000).optional(),
				}),
			)
			.mutation(({ input }) =>
				manager.command(input.key, input.command, input.args),
			),
		liveSessionIds: publicProcedure.query(() => manager.liveIds()),
		attachment: publicProcedure
			.input(
				keyInput.extend({
					itemId: z.string().min(1),
					index: z.number().int().min(0).max(100),
				}),
			)
			.query(({ input }) =>
				manager.attachment(input.key, input.itemId, input.index),
			),
		send: publicProcedure
			.input(
				keyInput.extend({
					text: z.string().max(1_000_000),
					model: z.string(),
					effort: z.string(),
					plan: z.boolean().optional(),
					fast: z.boolean().optional(),
					permission: z.enum(["default", "read-only", "full-access"]),
					images: z.array(chatImageUrlSchema).max(MAX_CHAT_IMAGES).optional(),
				}),
			)
			.mutation(({ input }) => manager.send(input)),
		interrupt: publicProcedure
			.input(keyInput)
			.mutation(({ input }) => manager.interrupt(input.key)),
		close: publicProcedure
			.input(keyInput)
			.mutation(({ input }) => manager.close(input.key)),
		linkedItem: publicProcedure
			.input(
				keyInput.extend({
					threadId: z.string().min(1).max(512),
					turnId: z.string().max(512),
					itemId: z.string().min(1).max(1024),
					imageIndex: z.number().int().nonnegative().optional(),
				}),
			)
			.query(({ input }) => linkedCodexItem(manager.get(input.key), input)),
		earlier: publicProcedure.input(historyInput).mutation(async ({ input }) => {
			const state = await manager.earlier(input.key);
			return input.deferDetails ? linkedCodexHistory(state) : state;
		}),
		answer: publicProcedure
			.input(
				keyInput.extend({
					id: z.string(),
					allow: z.boolean(),
					answers: z.record(z.string(), z.string()).optional(),
				}),
			)
			.mutation(({ input }) =>
				manager.answer(input.key, input.id, input.allow, input.answers),
			),
		stream: publicProcedure.input(historyInput).subscription(({ input }) =>
			observable<CodexSessionState>((emit) => {
				const listener = (state: CodexSessionState) =>
					emit.next(input.deferDetails ? linkedCodexHistory(state) : state);
				manager.on(input.key, listener);
				const state = manager.get(input.key);
				if (state) listener(state);
				return () => {
					manager.off(input.key, listener);
				};
			}),
		),
	});
