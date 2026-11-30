import { z } from "zod";
import { chatImageSchema, chatImageUrlSchema } from "./image-attachments";

export const ollamaTag = z
	.string()
	.trim()
	.min(1)
	.max(192)
	.regex(
		/^(?:(?:(?:hf\.co|registry\.ollama\.ai)\/)?[a-z0-9][a-z0-9_-]*\/)?[a-z0-9][a-z0-9._-]*(?::[a-z0-9][a-z0-9._-]*)?$/i,
		"Enter a model name or a library tag such as gemma2:9b.",
	)
	.refine(
		(value) => !/(?:^|[-.])cloud(?:$|[-.])/i.test(value.split(":")[1] ?? ""),
		"Choose a local model tag.",
	);
export const ollamaPaneKey = z.string().regex(/^[a-zA-Z0-9_-]{1,120}$/);
export const ollamaImage = chatImageSchema.extend({
	thumbnail: chatImageUrlSchema.optional(),
});
export type OllamaImage = z.infer<typeof ollamaImage>;

export const ollamaMessage = z.object({
	id: z.string().uuid(),
	role: z.enum(["user", "assistant"]),
	text: z.string(),
	at: z.number(),
	images: z
		.array(
			z.object({
				id: z.string().uuid(),
				name: z.string(),
				thumbnail: chatImageUrlSchema.optional(),
			}),
		)
		.optional(),
});
export type OllamaMessage = z.infer<typeof ollamaMessage>;
export const ollamaTranscript = z.object({
	messages: z.array(ollamaMessage),
	status: z.enum(["idle", "working", "stopped", "error"]),
	error: z.string().optional(),
});
export type OllamaTranscript = z.infer<typeof ollamaTranscript>;

export interface OllamaModel {
	name: string;
	parameters: string;
	quantization: string;
	bytes: number;
	vision: boolean;
}
export interface OllamaDownload {
	model: string;
	status: "downloading" | "complete" | "error" | "cancelled";
	detail: string;
	completed?: number;
	total?: number;
}

// These are downloadable library tags. Installed sizes and capabilities come from the daemon.
export const ollamaFamilies: ReadonlyArray<{
	name: string;
	id: string;
	sizes: readonly [string, ...string[]];
	vision: boolean | readonly string[];
}> = [
	{
		name: "Gemma 4",
		id: "gemma4",
		sizes: ["e2b", "e4b", "12b", "26b", "31b"],
		vision: true,
	},
	{
		name: "Gemma 3",
		id: "gemma3",
		sizes: ["270m", "1b", "4b", "12b", "27b"],
		vision: ["4b", "12b", "27b"],
	},
	{ name: "Gemma 2", id: "gemma2", sizes: ["2b", "9b", "27b"], vision: false },
	{
		name: "Qwen 3.5",
		id: "qwen3.5",
		vision: true,
		sizes: ["0.8b", "2b", "4b", "9b", "27b", "35b", "122b"],
	},
	{
		name: "Qwen 3",
		id: "qwen3",
		vision: false,
		sizes: ["0.6b", "1.7b", "4b", "8b", "14b", "30b", "32b", "235b"],
	},
	{
		name: "Qwen 3 VL",
		id: "qwen3-vl",
		vision: true,
		sizes: ["2b", "4b", "8b", "30b", "32b", "235b"],
	},
	{ name: "Llama 3.2", id: "llama3.2", sizes: ["1b", "3b"], vision: false },
	{
		name: "Llama 3.2 Vision",
		id: "llama3.2-vision",
		sizes: ["11b", "90b"],
		vision: true,
	},
];

export function canonicalOllamaTag(name: string) {
	const lower = name.trim().toLowerCase();
	return lower.includes(":") ? lower : `${lower}:latest`;
}

export function ollamaDownloadLabel(bytes: number) {
	return bytes < 1e9
		? `${Math.round(bytes / 1e6)} MB`
		: `${(bytes / 1e9).toFixed(1)} GB`;
}

export type OllamaChatEvent =
	| { type: "snapshot"; value: OllamaTranscript }
	| {
			type: "append";
			id: string;
			text: string;
			status: OllamaTranscript["status"];
			error?: string;
	  };

/** Send images and older messages once per turn, then stream reply text over IPC. */
export function ollamaChatEvents() {
	let lastId: string | undefined;
	let length = 0;
	return (value: OllamaTranscript): OllamaChatEvent => {
		const last = value.messages.at(-1);
		let event: OllamaChatEvent;
		if (
			last?.role === "assistant" &&
			last.id === lastId &&
			last.text.length >= length
		) {
			event = {
				type: "append",
				id: last.id,
				text: last.text.slice(length),
				status: value.status,
				error: value.error,
			};
		} else {
			event = { type: "snapshot", value };
		}
		lastId = last?.id;
		length = last?.text.length ?? 0;
		return event;
	};
}

export function applyOllamaEvent(
	previous: OllamaTranscript | undefined,
	event: OllamaChatEvent,
): OllamaTranscript | undefined {
	if (event.type === "snapshot") return event.value;
	const last = previous?.messages.at(-1);
	if (!previous || !last || last.id !== event.id) return previous;
	return {
		status: event.status,
		error: event.error,
		messages: event.text
			? [
					...previous.messages.slice(0, -1),
					{ ...last, text: last.text + event.text },
				]
			: previous.messages,
	};
}
