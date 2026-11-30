import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { OllamaImage } from "shared/ollama";
import { type ChatInput, OllamaClient } from "./client";
import { OllamaSessions } from "./session-manager";

class TestClient extends OllamaClient {
	calls: ChatInput[][] = [];
	hold = false;
	startedPull = 0;
	release?: () => void;
	override async installed(name: string) {
		return {
			name,
			vision: name === "image:9b",
			parameters: "9B",
			bytes: 100,
			quantization: "Q4",
		};
	}
	override async chat(
		_model: string,
		messages: ChatInput[],
		signal: AbortSignal,
		output: (s: string) => void,
	) {
		this.calls.push(messages);
		output("partial");
		if (this.hold)
			await new Promise<void>((res, rej) => {
				this.release = res;
				signal.addEventListener("abort", () => rej(new Error("stopped")), {
					once: true,
				});
			});
		output(" reply");
	}
	override async pull(
		_name: string,
		signal: AbortSignal,
		progress: Parameters<OllamaClient["pull"]>[2],
	) {
		this.startedPull++;
		progress({ status: "pulling weights", total: 100, completed: 25 });
		await new Promise<void>((res, rej) => {
			this.release = res;
			signal.addEventListener("abort", () => rej(new Error("cancelled")), {
				once: true,
			});
		});
	}
}
let root: string;
let client: TestClient;
let m: OllamaSessions;
beforeEach(async () => {
	root = await mkdtemp(join(tmpdir(), "gatedspace-ollama-test-"));
	client = new TestClient();
	m = new OllamaSessions(root, client);
});
afterEach(async () => {
	await m.close("p1");
	await rm(root, { recursive: true, force: true });
});
async function settled() {
	for (let i = 0; i < 200 && (await m.get("p1")).status === "working"; i++)
		await Bun.sleep(5);
	await m.close("p1");
	return m.get("p1");
}
const image: OllamaImage = {
	name: "test.png",
	mediaType: "image/png",
	data: "YWJj",
	thumbnail: "data:image/png;base64,YWJj",
};
test("keeps images and full conversation across a restart and a model switch", async () => {
	await m.send("p1", "image:9b", "describe", [image]);
	expect((await settled()).messages).toHaveLength(2);
	m = new OllamaSessions(root, client);
	await m.send("p1", "image:9b", "what else?", []);
	await settled();
	expect(client.calls[1]).toEqual([
		{ role: "user", content: "describe", images: ["YWJj"] },
		{ role: "assistant", content: "partial reply" },
		{ role: "user", content: "what else?" },
	]);
	await m.send("p1", "text:3b", "summarize", []);
	await settled();
	expect(client.calls[2][0]).toEqual({
		role: "user",
		content: "describe\n[Image: test.png]",
	});
	expect(
		(await readFile(join(root, "p1", "chat.json"), "utf8")).includes(
			'"data":"YWJj"',
		),
	).toBe(false);
	expect((await m.get("p2")).messages).toHaveLength(0);
});
test("rejects images on text models without consuming a turn", async () => {
	await expect(m.send("p1", "text:3b", "", [image])).rejects.toThrow("vision");
	expect((await m.get("p1")).messages).toEqual([]);
});
test("interrupts a stream, preserves its partial reply and releases the pane for the next turn", async () => {
	client.hold = true;
	await m.send("p1", "text:3b", "first", []);
	await expect(m.send("p1", "text:3b", "again", [])).rejects.toThrow(
		"progress",
	);
	await m.stop("p1");
	expect((await settled()).status).toBe("stopped");
	expect((await m.get("p1")).messages.at(-1)?.text).toBe("partial");
	client.hold = false;
	await m.send("p1", "text:3b", "next", []);
	expect((await settled()).messages).toHaveLength(4);
});
test("shares a single download per model, supports cancel and retry", async () => {
	m.download("gemma2:9b");
	m.download("gemma2:9b");
	expect(client.startedPull).toBe(1);
	expect(m.downloads()[0].completed).toBe(25);
	m.cancelDownload("gemma2:9b");
	await Bun.sleep(0);
	expect(m.downloads()[0].status).toBe("cancelled");
	m.download("gemma2:9b");
	client.release?.();
	await Bun.sleep(0);
	expect(m.downloads()[0].status).toBe("complete");
});

test("desktop tRPC caller selects a model, streams a turn and rejects invalid image input", async () => {
	const { createOllamaRouter } = await import("lib/trpc/routers/ollama");
	const caller = createOllamaRouter(m).createCaller({});
	const events = await caller.stream({ key: "p1" });
	const received: string[] = [];
	const sub = events.subscribe({ next: (event) => received.push(event.type) });
	try {
		await Bun.sleep(10);
		await caller.send({ key: "p1", model: "text:3b", text: "hello" });
		await Bun.sleep(100);
		expect(client.calls[0]).toEqual([{ role: "user", content: "hello" }]);
		expect(received[0]).toBe("snapshot");
		await expect(
			caller.send({
				key: "p1",
				model: "image:9b",
				text: "bad",
				images: [{ name: "broken", mediaType: "image/png", data: "%%%" }],
			}),
		).rejects.toThrow();
	} finally {
		sub.unsubscribe();
		await caller.close({ key: "p1" });
	}
});
