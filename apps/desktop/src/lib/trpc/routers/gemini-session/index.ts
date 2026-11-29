import { observable } from "@trpc/server/observable";
import { geminiSessionManager as manager } from "main/lib/gemini-session/session-manager";
import type { GeminiSessionSnapshot } from "shared/gemini-session";
import {
	chatImageSchema,
	chatImageUrlSchema,
	MAX_CHAT_IMAGES,
} from "shared/image-attachments";
import { z } from "zod";
import { publicProcedure, router } from "../..";

const keyInput = z.object({ key: z.string().min(1).max(200) });
/** Streaming text arrives in many small chunks; one snapshot per frame is plenty. */
const COALESCE_MS = 50;

export const createGeminiSessionRouter = () =>
	router({
		start: publicProcedure
			.input(
				keyInput.extend({
					workspaceId: z.string().optional(),
					cwd: z.string().min(1),
					title: z.string().max(200).optional(),
					resumeSessionId: z
						.string()
						.regex(/^[a-zA-Z0-9_-]+$/)
						.max(200)
						.optional(),
				}),
			)
			.mutation(({ input }) => manager.start(input)),
		signIn: publicProcedure
			.input(keyInput)
			.mutation(({ input }) => manager.signIn(input.key)),
		setOption: publicProcedure
			.input(
				keyInput.extend({
					configId: z.string().min(1).max(200),
					value: z.string().min(1).max(300),
				}),
			)
			.mutation(({ input }) =>
				manager.setOption(input.key, input.configId, input.value),
			),
		get: publicProcedure
			.input(keyInput)
			.query(({ input }) => manager.get(input.key) ?? null),
		send: publicProcedure
			.input(
				keyInput.extend({
					text: z.string().max(200_000),
					images: z
						.array(
							chatImageSchema.extend({
								thumbnail: chatImageUrlSchema.optional(),
							}),
						)
						.max(MAX_CHAT_IMAGES)
						.optional(),
				}),
			)
			.mutation(({ input }) => {
				manager.send(input.key, input.text, input.images);
			}),
		interrupt: publicProcedure
			.input(keyInput)
			.mutation(({ input }) => manager.interrupt(input.key)),
		/** A person's choice. `optionId: null` declines the request. */
		respondPermission: publicProcedure
			.input(
				keyInput.extend({
					requestId: z.string().min(1).max(200),
					optionId: z.string().min(1).max(200).nullable(),
				}),
			)
			.mutation(({ input }) =>
				manager.respondPermission(input.key, input.requestId, input.optionId),
			),
		close: publicProcedure
			.input(keyInput.extend({ forget: z.boolean().optional() }))
			.mutation(({ input }) => manager.close(input.key, input.forget)),
		stream: publicProcedure.input(keyInput).subscription(({ input }) =>
			observable<GeminiSessionSnapshot | null>((emit) => {
				let timer: ReturnType<typeof setTimeout> | undefined;
				const flush = () => {
					timer = undefined;
					emit.next(manager.get(input.key) ?? null);
				};
				const listener = () => {
					timer ??= setTimeout(flush, COALESCE_MS);
				};
				manager.on(`change:${input.key}`, listener);
				flush();
				return () => {
					if (timer) clearTimeout(timer);
					manager.off(`change:${input.key}`, listener);
				};
			}),
		),
	});
