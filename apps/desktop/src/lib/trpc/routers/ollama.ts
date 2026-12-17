import { observable } from "@trpc/server/observable";
import { ollamaDownloadBytes } from "main/lib/ollama/client";
import { ollamaSessions } from "main/lib/ollama/session-manager";
import { MAX_CHAT_IMAGES } from "shared/image-attachments";
import {
	type OllamaDownload,
	ollamaChatEvents,
	ollamaImage,
	ollamaPaneKey,
	ollamaTag,
} from "shared/ollama";
import { z } from "zod";
import { publicProcedure, router } from "..";

const pane = z.object({ key: ollamaPaneKey });
const choice = z.object({ model: ollamaTag });

// Coalesce token and download progress events before crossing Electron IPC.
function watch<T>(
	manager: typeof ollamaSessions,
	event: string,
	current: () => T | Promise<T>,
) {
	return observable<T>((emit) => {
		let watching = true;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const flush = async () => {
			timer = undefined;
			try {
				const value = await current();
				if (watching) emit.next(value);
			} catch (error) {
				if (watching) emit.error(error);
			}
		};
		const changed = () => {
			timer ??= setTimeout(flush, 60);
		};
		manager.on(event, changed);
		void flush();
		return () => {
			watching = false;
			clearTimeout(timer);
			manager.off(event, changed);
		};
	});
}

export const createOllamaRouter = (manager = ollamaSessions) =>
	router({
		downloadSize: publicProcedure
			.input(choice)
			.query(({ input }) => ollamaDownloadBytes(input.model)),
		models: publicProcedure
			.input(pane.optional())
			.query(() => manager.client.models()),
		stream: publicProcedure.input(pane).subscription(({ input }) => {
			const encode = ollamaChatEvents();
			return watch(manager, `change:${input.key}`, async () =>
				encode(await manager.get(input.key)),
			);
		}),
		send: publicProcedure
			.input(
				pane.extend({
					model: ollamaTag,
					text: z.string().max(200_000),
					images: z.array(ollamaImage).max(MAX_CHAT_IMAGES).default([]),
				}),
			)
			.mutation(({ input }) =>
				manager.send(input.key, input.model, input.text, input.images),
			),
		stop: publicProcedure
			.input(pane)
			.mutation(({ input }) => manager.stop(input.key)),
		close: publicProcedure
			.input(pane)
			.mutation(({ input }) => manager.close(input.key)),
		downloads: publicProcedure.subscription(() =>
			watch<OllamaDownload[]>(manager, "downloads", () => manager.downloads()),
		),
		download: publicProcedure
			.input(choice)
			.mutation(({ input }) => manager.download(input.model)),
		cancelDownload: publicProcedure
			.input(choice)
			.mutation(({ input }) => manager.cancelDownload(input.model)),
	});
