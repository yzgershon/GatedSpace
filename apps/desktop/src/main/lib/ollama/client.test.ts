import { describe, expect, test } from "bun:test";
import { canonicalOllamaTag, ollamaFamilies, ollamaTag } from "shared/ollama";
import { OllamaClient } from "./client";

function chunks(...parts: Uint8Array[]) {
	return new Response(
		new ReadableStream({
			start(c) {
				for (const p of parts) c.enqueue(p);
				c.close();
			},
		}),
	);
}
function using(handler: (path: string, init: RequestInit) => Response) {
	return new OllamaClient("http://127.0.0.1:11434", (async (
		url: string,
		init: RequestInit,
	) => handler(new URL(url).pathname, init)) as typeof fetch);
}
describe("Ollama models and transport", () => {
	test("catalog sizes use exact model tags, including Gemma 9B and Qwen variants", () => {
		expect(ollamaFamilies.find((f) => f.id === "gemma2")?.sizes).toContain(
			"9b",
		);
		expect(ollamaFamilies.find((f) => f.id === "qwen3")?.sizes).toContain(
			"14b",
		);
		expect(canonicalOllamaTag("Gemma4")).toBe("gemma4:latest");
		expect(ollamaTag.safeParse("team/qwen:8b-q4_K_M").success).toBe(true);
		for (const bad of [
			"",
			"../weights",
			"http://elsewhere/x",
			"some:cloud",
			"x:8b-cloud",
		])
			expect(ollamaTag.safeParse(bad).success).toBe(false);
	});
	test("reads parameter sizes, skips cloud and embeddings and re-checks changed digests", async () => {
		let vision = true;
		let digest = "d1";
		let shown = 0;
		const client = using((path, init) => {
			if (path === "/api/tags")
				return Response.json({
					models: [
						"local:9b",
						"cloud-alias:latest",
						"embed:latest",
						"host:cloud",
					].map((name) => ({
						name,
						size: 32,
						digest,
						details: { parameter_size: "9.2B", quantization_level: "Q4_K_M" },
					})),
				});
			const { model } = JSON.parse(String(init.body));
			shown++;
			return Response.json(
				model.startsWith("cloud-alias")
					? { remote_model: "private-remote", capabilities: ["completion"] }
					: {
							capabilities: model.startsWith("embed")
								? ["embedding"]
								: vision
									? ["completion", "vision"]
									: ["completion"],
						},
			);
		});
		expect(await client.models()).toEqual([
			{
				name: "local:9b",
				parameters: "9.2B",
				quantization: "Q4_K_M",
				bytes: 32,
				vision: true,
			},
		]);
		expect((await client.installed("local:9b")).vision).toBe(true);
		expect(shown).toBe(3);
		digest = "d2";
		vision = false;
		expect((await client.models())[0].vision).toBe(false);
		await expect(client.installed("missing:9b")).rejects.toThrow("unavailable");
	});
	test("removing one model during refresh keeps the other models available", async () => {
		const client = using((path, init) => {
			if (path === "/api/tags")
				return Response.json({
					models: ["first", "second"].map((name) => ({
						name,
						digest: name,
						size: 1,
					})),
				});
			if (JSON.parse(String(init.body)).model === "first")
				return Response.json({ error: "model was removed" }, { status: 404 });
			return Response.json({ capabilities: ["completion"] });
		});
		expect((await client.models()).map((m) => m.name)).toEqual(["second"]);
	});
	test("reads split UTF-8 across NDJSON chunks and checks the final frame", async () => {
		const first = new TextEncoder().encode(
			'{"message":{"content":"☀"}}\n{"done":true}',
		);
		const at = first.indexOf(0xe2) + 1;
		const client = using((_, init) => {
			expect(init.redirect).toBe("error");
			return chunks(first.slice(0, at), first.slice(at));
		});
		let text = "";
		await client.chat("x", [], new AbortController().signal, (v) => {
			text += v;
		});
		expect(text).toBe("☀");
	});
	test("surfaces streamed errors, truncated replies and failed pulls", async () => {
		const signal = new AbortController().signal;
		await expect(
			using(() => new Response('{"error":"not enough memory"}')).chat(
				"x",
				[],
				signal,
				() => {},
			),
		).rejects.toThrow("not enough memory");
		await expect(
			using(() => new Response('{"message":{"content":"partial"}}')).chat(
				"x",
				[],
				signal,
				() => {},
			),
		).rejects.toThrow("disconnected");
		await expect(
			using(() => new Response('{"status":"verifying"}')).pull(
				"gemma2:9b",
				signal,
				() => {},
			),
		).rejects.toThrow("download");
	});
});

test("stream updates carry only the new assistant text and final status after the initial snapshot", async () => {
	const { applyOllamaEvent, ollamaChatEvents } = await import("shared/ollama");
	const encode = ollamaChatEvents();
	const messages = [
		{ id: "reply", role: "assistant" as const, text: "", at: 1 },
	];
	let rendered = applyOllamaEvent(
		undefined,
		structuredClone(encode({ status: "working", messages })),
	);
	messages[0].text = "Hello";
	const first = encode({ status: "working", messages });
	expect(first).toMatchObject({ type: "append", text: "Hello" });
	expect(first).not.toHaveProperty("value");
	rendered = applyOllamaEvent(rendered, first);
	messages[0].text += " there";
	const last = encode({ status: "idle", messages });
	expect(last).toMatchObject({ type: "append", text: " there" });
	expect(applyOllamaEvent(rendered, last)).toMatchObject({
		status: "idle",
		messages: [{ text: "Hello there" }],
	});
});
