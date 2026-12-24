import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
	canonicalOllamaTag,
	type OllamaDownload,
	type OllamaImage,
	type OllamaMessage,
	type OllamaTranscript,
	ollamaPaneKey,
	ollamaTag,
	ollamaTranscript,
} from "shared/ollama";
import { SUPERSET_HOME_DIR } from "../app-environment";
import { assertCanWrite } from "../linked-devices/continuation/write-guard";
import { sessionEvents } from "../notifications/session-events";
import { type ChatInput, OllamaClient } from "./client";

interface Session {
	value: OllamaTranscript;
	controller?: AbortController;
	finished?: Promise<void>;
}
const message = (error: unknown) =>
	error instanceof Error ? error.message : String(error);

export class OllamaSessions extends EventEmitter {
	private sessions = new Map<string, Promise<Session>>();
	private pulls = new Map<
		string,
		{ state: OllamaDownload; controller: AbortController }
	>();
	constructor(
		private readonly root: string,
		readonly client = new OllamaClient(),
	) {
		super();
	}

	private directory(key: string) {
		return join(this.root, ollamaPaneKey.parse(key));
	}
	private async read(key: string): Promise<Session> {
		try {
			const json = await readFile(
				join(this.directory(key), "chat.json"),
				"utf8",
			);
			const value = ollamaTranscript.parse(JSON.parse(json));
			if (value.status === "working") value.status = "stopped";
			return { value };
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
			return { value: { messages: [], status: "idle" } };
		}
	}
	private open(key: string) {
		let session = this.sessions.get(key);
		if (!session) {
			session = this.read(key)
				.then((session) => {
					sessionEvents.open(key, "ollama");
					if (session.value.status === "error")
						sessionEvents.status(key, "error");
					return session;
				})
				.catch((error) => {
					this.sessions.delete(key);
					throw error;
				});
			this.sessions.set(key, session);
		}
		return session;
	}
	async get(key: string) {
		return (await this.open(key)).value;
	}
	async isBusy(key: string) {
		return !!(await this.sessions.get(key))?.controller;
	}
	private async save(key: string, value: OllamaTranscript) {
		const dir = this.directory(key);
		await mkdir(dir, { recursive: true, mode: 0o700 });
		const temp = join(dir, "chat.tmp");
		await writeFile(temp, JSON.stringify(value), { mode: 0o600 });
		await rename(temp, join(dir, "chat.json"));
	}

	async send(key: string, name: string, text: string, images: OllamaImage[]) {
		if (!text.trim() && !images.length)
			throw new Error("Write a message or attach an image.");
		const session = await this.open(key);
		assertCanWrite(key);
		if (session.controller)
			throw new Error("This conversation already has a reply in progress.");
		const controller = new AbortController();
		const newFiles: string[] = [];
		session.controller = controller;
		let finish!: () => void;
		session.finished = new Promise<void>((resolve) => {
			finish = resolve;
		});
		try {
			const model = await this.client.installed(name);
			if (images.length && !model.vision)
				throw new Error("Choose a vision model to send images.");
			const dir = this.directory(key);
			await mkdir(dir, { recursive: true, mode: 0o700 });
			const attachments: NonNullable<OllamaMessage["images"]> = [];
			for (const img of images) {
				controller.signal.throwIfAborted();
				const id = randomUUID();
				const path = join(dir, id);
				newFiles.push(path);
				await writeFile(path, Buffer.from(img.data, "base64"), { mode: 0o600 });
				attachments.push({ id, name: img.name, thumbnail: img.thumbnail });
			}
			controller.signal.throwIfAborted();
			const user: OllamaMessage = {
				id: randomUUID(),
				at: Date.now(),
				role: "user",
				text: text.trim(),
				images: attachments.length ? attachments : undefined,
			};
			const history = [...session.value.messages, user];
			const input: ChatInput[] = await Promise.all(
				history
					.filter((m) => m.text || m.images?.length)
					.map(async (m) => {
						if (!m.images?.length) return { role: m.role, content: m.text };
						if (!model.vision)
							return {
								role: m.role,
								content: [m.text, ...m.images.map((i) => `[Image: ${i.name}]`)]
									.filter(Boolean)
									.join("\n"),
							};
						return {
							role: m.role,
							content: m.text,
							images: await Promise.all(
								m.images.map((i) => readFile(join(dir, i.id), "base64")),
							),
						};
					}),
			);
			controller.signal.throwIfAborted();
			const assistant: OllamaMessage = {
				id: randomUUID(),
				at: Date.now(),
				role: "assistant",
				text: "",
			};
			const value: OllamaTranscript = {
				messages: [...history, assistant],
				status: "working",
			};
			await this.save(key, value);
			newFiles.length = 0;
			session.value = value;
			sessionEvents.work(key, assistant.id);
			this.emit(`change:${key}`);
			void this.reply(
				key,
				session,
				model.name,
				input,
				assistant,
				controller,
			).finally(finish);
		} catch (error) {
			await Promise.allSettled(newFiles.map((path) => unlink(path)));
			finish();
			session.controller = undefined;
			throw error;
		}
	}

	private async reply(
		key: string,
		session: Session,
		model: string,
		input: ChatInput[],
		assistant: OllamaMessage,
		controller: AbortController,
	) {
		const final: OllamaTranscript = { ...session.value, status: "idle" };
		try {
			await this.client.chat(model, input, controller.signal, (text) => {
				assistant.text += text;
				this.emit(`change:${key}`);
			});
		} catch (error) {
			final.status = controller.signal.aborted ? "stopped" : "error";
			if (!controller.signal.aborted) final.error = message(error);
		}
		try {
			await this.save(key, final);
		} catch (error) {
			final.status = "error";
			final.error = `Could not save this conversation: ${message(error)}`;
		}
		session.value = final;
		session.controller = undefined;
		if (final.status === "idle") sessionEvents.finish(key, assistant.id, true);
		else sessionEvents.status(key, final.status === "error" ? "error" : "idle");
		this.emit(`change:${key}`);
	}

	async stop(key: string) {
		const session = await this.sessions.get(key);
		session?.controller?.abort();
	}
	async close(key: string) {
		const loading = this.sessions.get(key);
		const session = await loading;
		if (!session) return;
		session.controller?.abort();
		await session.finished;
		if (this.sessions.get(key) === loading) {
			this.sessions.delete(key);
			sessionEvents.close(key);
		}
	}

	downloads() {
		return [...this.pulls.values()].map(({ state }) => state);
	}
	download(input: string) {
		const model = canonicalOllamaTag(ollamaTag.parse(input));
		if (this.pulls.get(model)?.state.status === "downloading") return;
		const controller = new AbortController();
		const state: OllamaDownload = {
			model,
			status: "downloading",
			detail: "Getting manifest",
		};
		this.pulls.set(model, { state, controller });
		this.emit("downloads");
		void this.client
			.pull(model, controller.signal, (part) => {
				state.detail = part.status ?? state.detail;
				state.total = part.total;
				state.completed = part.completed;
				this.emit("downloads");
			})
			.then(async () => {
				await this.client.installed(model);
				state.status = "complete";
				state.detail = "Downloaded";
			})
			.catch((error) => {
				state.status = controller.signal.aborted ? "cancelled" : "error";
				state.detail = controller.signal.aborted
					? "Download cancelled"
					: message(error);
			})
			.finally(() => this.emit("downloads"));
	}
	cancelDownload(input: string) {
		this.pulls.get(canonicalOllamaTag(input))?.controller.abort();
	}
}
export const ollamaSessions = new OllamaSessions(
	join(SUPERSET_HOME_DIR, "ollama-sessions"),
);
