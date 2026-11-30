import {
	canonicalOllamaTag,
	type OllamaModel,
	ollamaFamilies,
	ollamaTag,
} from "shared/ollama";

interface TagEntry {
	name: string;
	digest: string;
	size: number;
	details?: { parameter_size?: string; quantization_level?: string };
}
interface ModelInfo {
	capabilities?: string[];
	remote_model?: string;
	remote_host?: string;
	details?: { families?: string[] };
	projector_info?: object;
}
export interface ChatInput {
	role: "user" | "assistant";
	content: string;
	images?: string[];
}
interface Frame {
	error?: string;
	message?: { content?: string };
	done?: boolean;
	status?: string;
	digest?: string;
	total?: number;
	completed?: number;
}

class OllamaHttpError extends Error {
	constructor(
		readonly status: number,
		detail: string,
	) {
		super(detail);
	}
}

async function* frames(response: Response): AsyncGenerator<Frame> {
	if (!response.body) throw new Error("Ollama returned an empty response.");
	const reader = response.body.getReader();
	const decoder = new TextDecoder();
	let pending = "";
	const parse = (line: string): Frame => {
		const frame: Frame = JSON.parse(line);
		if (frame.error) throw new Error(frame.error);
		return frame;
	};
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			pending += decoder.decode(value, { stream: true });
			let newline = pending.indexOf("\n");
			while (newline >= 0) {
				const line = pending.slice(0, newline).trim();
				pending = pending.slice(newline + 1);
				if (line) yield parse(line);
				newline = pending.indexOf("\n");
			}
		}
		pending += decoder.decode();
		if (pending.trim()) yield parse(pending);
	} finally {
		await reader.cancel().catch(() => {});
		reader.releaseLock();
	}
}

/** Only catalog choices request public package metadata, on the Download tab. */
export async function ollamaDownloadBytes(tag: string): Promise<number | null> {
	const [name, variant] = tag.split(":");
	if (
		!ollamaFamilies.some(
			(f) => f.id === name && f.sizes.some((size) => size === variant),
		)
	)
		return null;
	try {
		const response = await fetch(
			`https://registry.ollama.ai/v2/library/${name}/manifests/${variant}`,
			{
				headers: {
					Accept: "application/vnd.docker.distribution.manifest.v2+json",
				},
				signal: AbortSignal.timeout(5000),
				redirect: "error",
			},
		);
		if (!response.ok) return null;
		const manifest = (await response.json()) as { layers: { size: number }[] };
		const total = manifest.layers.reduce((sum, layer) => sum + layer.size, 0);
		return Number.isSafeInteger(total) && total > 0 ? total : null;
	} catch {
		return null;
	}
}

export class OllamaClient {
	private details = new Map<
		string,
		{ digest: string; model: OllamaModel | null }
	>();
	constructor(
		private readonly base = "http://127.0.0.1:11434",
		private readonly request: typeof fetch = fetch,
	) {}

	private async api(path: string, signal: AbortSignal, body?: object) {
		let response: Response;
		try {
			response = await this.request(`${this.base}/api/${path}`, {
				method: body ? "POST" : "GET",
				redirect: "error",
				signal,
				headers: body ? { "Content-Type": "application/json" } : undefined,
				body: body ? JSON.stringify(body) : undefined,
			});
		} catch (error) {
			if (signal.aborted) throw error;
			throw new Error(
				"Cannot reach Ollama on this computer. Open the Ollama app, then refresh.",
			);
		}
		if (!response.ok) {
			const detail = (await response.json().catch(() => ({}))) as {
				error?: string;
			};
			throw new OllamaHttpError(
				response.status,
				detail.error || `Ollama returned HTTP ${response.status}.`,
			);
		}
		return response;
	}

	async models(): Promise<OllamaModel[]> {
		const { models } = (await (
			await this.api("tags", AbortSignal.timeout(10_000))
		).json()) as { models: TagEntry[] };
		const found = await Promise.all(
			models
				.filter(({ name }) => ollamaTag.safeParse(name).success)
				.map(async (tag) => {
					const cached = this.details.get(tag.name);
					if (cached?.digest && cached.digest === tag.digest)
						return cached.model;
					let info: ModelInfo;
					try {
						const response = await this.api(
							"show",
							AbortSignal.timeout(10_000),
							{ model: tag.name },
						);
						info = await response.json();
					} catch (error) {
						// The daemon may remove a tag between the list and detail requests.
						if (error instanceof OllamaHttpError && error.status === 404)
							return null;
						throw error;
					}
					const chat =
						!info.remote_model &&
						!info.remote_host &&
						(!info.capabilities || info.capabilities.includes("completion"));
					const model = chat
						? {
								name: tag.name,
								parameters: tag.details?.parameter_size ?? "",
								quantization: tag.details?.quantization_level ?? "",
								bytes: tag.size,
								vision:
									info.capabilities?.includes("vision") ??
									Boolean(
										info.projector_info ||
											info.details?.families?.includes("clip"),
									),
							}
						: null;
					this.details.set(tag.name, { digest: tag.digest, model });
					return model;
				}),
		);
		return found.filter((m): m is OllamaModel => m !== null);
	}

	async installed(name: string) {
		const tag = canonicalOllamaTag(ollamaTag.parse(name));
		const model = (await this.models()).find(
			(m) => canonicalOllamaTag(m.name) === tag,
		);
		if (!model)
			throw new Error(
				"This model is unavailable. Choose an installed local chat model or download one.",
			);
		return model;
	}

	async chat(
		model: string,
		messages: ChatInput[],
		signal: AbortSignal,
		onText: (text: string) => void,
	) {
		const response = await this.api("chat", signal, {
			model,
			messages,
			stream: true,
		});
		for await (const part of frames(response)) {
			if (part.message?.content) onText(part.message.content);
			if (part.done) return;
		}
		throw new Error("Ollama disconnected before finishing its reply.");
	}

	async pull(
		name: string,
		signal: AbortSignal,
		progress: (part: Frame) => void,
	) {
		const response = await this.api("pull", signal, {
			model: ollamaTag.parse(name),
			stream: true,
		});
		for await (const part of frames(response)) {
			progress(part);
			if (part.status === "success") return;
		}
		throw new Error("Ollama disconnected before the download finished.");
	}
}
