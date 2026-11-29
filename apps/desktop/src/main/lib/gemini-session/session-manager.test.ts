import { beforeEach, expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { type GeminiChild, GeminiSessionManager } from "./session-manager";

type Message = {
	jsonrpc?: string;
	id?: number | string;
	method?: string;
	params?: Record<string, unknown>;
	result?: unknown;
	error?: { code: number; message: string };
};

/** Speaks just enough ACP to stand in for `agy acp`. */
class FakeGemini extends EventEmitter implements GeminiChild {
	stdout = new EventEmitter();
	stderr = new EventEmitter();
	received: Message[] = [];
	prompts: Message[] = [];
	killed = false;
	history: Array<Record<string, unknown>> = [];
	stdin = {
		write: (chunk: string) => {
			for (const line of chunk.split("\n").filter(Boolean)) {
				const message = JSON.parse(line) as Message;
				this.received.push(message);
				queueMicrotask(() => this.handle(message));
			}
		},
		end: () => {},
		on: () => {},
	};
	kill() {
		this.killed = true;
		queueMicrotask(() => this.emit("exit", null));
	}
	send(message: Message) {
		this.stdout.emit(
			"data",
			`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`,
		);
	}
	update(update: Record<string, unknown>, sessionId = "s-1") {
		this.send({ method: "session/update", params: { sessionId, update } });
	}
	text(sessionUpdate: string, text: string) {
		this.update({ sessionUpdate, content: { type: "text", text } });
	}
	private handle(message: Message) {
		if (message.method === "initialize")
			this.send({
				id: message.id,
				result: {
					protocolVersion: 1,
					authMethods: [{ id: "gemini-api-key" }, { id: "oauth-personal" }],
					agentCapabilities: { promptCapabilities: { image: true } },
				},
			});
		if (message.method === "authenticate")
			this.send({ id: message.id, result: {} });
		if (message.method === "session/set_config_option")
			this.send({
				id: message.id,
				result: {
					configOptions: [
						{
							id: "model",
							category: "model",
							name: "Model",
							type: "select",
							currentValue: message.params?.value,
							options: [{ value: "available", name: "Available" }],
						},
					],
				},
			});
		if (message.method === "session/new" || message.method === "session/load") {
			this.send({
				id: message.id,
				result: {
					...(message.method === "session/new" ? { sessionId: "s-1" } : {}),
					modes: {
						currentModeId: "default",
						availableModes: [{ id: "default", name: "Default" }],
					},
					models: { currentModelId: "gemini-test" },
					configOptions: [
						{
							id: "model",
							category: "model",
							name: "Model",
							type: "select",
							currentValue: "available",
							options: [
								{
									group: "Google",
									options: [{ name: "Available", value: "available" }],
								},
							],
						},
					],
				},
			});
			for (const h of this.history) this.update(h);
		}
		if (message.method === "session/prompt") this.prompts.push(message);
	}
}

let children: FakeGemini[];
/** History the next spawned process replays on session/load. */
let nextHistory: Array<Record<string, unknown>>;
let calls: Array<[string, ...unknown[]]>;
let manager: GeminiSessionManager;
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const record =
	(name: string) =>
	(...args: unknown[]) =>
		void calls.push([name, ...args]);

let remembered = true;
beforeEach(() => {
	remembered = true;
	children = [];
	nextHistory = [];
	calls = [];
	manager = new GeminiSessionManager({
		resolve: () => ({ command: "agy", args: ["acp"] }),
		remembered: () => remembered,
		remember: () => {
			remembered = true;
		},
		spawn: () => {
			const child = new FakeGemini();
			child.history = nextHistory;
			children.push(child);
			return child;
		},
		events: {
			open: record("open"),
			bind: record("bind"),
			work: record("work"),
			finish: record("finish"),
			status: record("status"),
			close: record("close"),
		},
	});
});

const start = (resumeSessionId?: string, key = "pane-1") =>
	manager.start({ key, cwd: "C:/school", workspaceId: "w", resumeSessionId });

test("opens a new ACP session without file system capabilities and reports its mode", async () => {
	const s = await start();
	const [init, auth, created] = children[0].received;
	expect(auth).toMatchObject({
		method: "authenticate",
		params: { methodId: "oauth-personal" },
	});
	expect(init.method).toBe("initialize");
	expect(init.params?.clientCapabilities).toEqual({
		fs: { readTextFile: false, writeTextFile: false },
	});
	expect(created).toMatchObject({
		method: "session/new",
		params: { cwd: "C:/school", mcpServers: [] },
	});
	expect(s).toMatchObject({
		status: "idle",
		sessionId: "s-1",
		mode: { id: "default", name: "Default" },
		model: "available",
	});
	expect(calls).toEqual([
		["open", "pane-1", "gemini", "w"],
		["bind", "pane-1", "s-1", "Gemini"],
	]);
	// A live session is left alone.
	await start();
	expect(children).toHaveLength(1);
});

test("streams one turn: the reply is attached to the turn and finishes successfully", async () => {
	await start();
	const turnId = manager.send("pane-1", "[Ensemble message m1]\nHello");
	expect(manager.get("pane-1")?.status).toBe("working");
	expect(() => manager.send("pane-1", "again")).toThrow("still working");
	await flush();
	const gemini = children[0];
	expect(gemini.prompts[0].params).toEqual({
		sessionId: "s-1",
		prompt: [{ type: "text", text: "[Ensemble message m1]\nHello" }],
	});
	gemini.text("agent_thought_chunk", "Planning");
	gemini.text("agent_message_chunk", "Draft ");
	gemini.text("agent_message_chunk", "ready.");
	gemini.text(
		"user_message_chunk",
		"echo that must not count as a new user turn",
	);
	gemini.update({
		sessionUpdate: "tool_call",
		toolCallId: "t1",
		title: "Read essay.md",
		status: "pending",
		kind: "read",
	});
	gemini.update({
		sessionUpdate: "tool_call_update",
		toolCallId: "t1",
		status: "completed",
	});
	gemini.send({ id: gemini.prompts[0].id, result: { stopReason: "end_turn" } });
	await flush();
	const s = manager.get("pane-1");
	expect(s?.status).toBe("idle");
	expect(s?.turns).toEqual([
		{
			id: turnId,
			startedAt: expect.any(Number),
			status: "completed",
			stopReason: "end_turn",
		},
	]);
	expect(
		s?.items.map((i) => [i.kind, "text" in i ? i.text : i.status]),
	).toEqual([
		["user", "[Ensemble message m1]\nHello"],
		["thought", "Planning"],
		["assistant", "Draft ready."],
		["tool", "completed"],
	]);
	expect(
		s?.items.every((i) => i.kind === "notice" || i.turnId === turnId),
	).toBe(true);
	expect(calls.slice(-2)).toEqual([
		["work", "pane-1", turnId],
		["finish", "pane-1", turnId, true],
	]);
});

test("holds a permission request for a person, accepting only the offered options", async () => {
	await start();
	manager.send("pane-1", "Edit the draft");
	await flush();
	const gemini = children[0];
	gemini.send({
		id: 41,
		method: "session/request_permission",
		params: {
			sessionId: "s-1",
			toolCall: {
				title: "Write draft.md",
				kind: "edit",
				content: [{ type: "diff", path: "C:/school/draft.md" }],
			},
			options: [
				{ optionId: "proceed_once", name: "Allow", kind: "allow_once" },
				{ optionId: "cancel", name: "Reject", kind: "reject_once" },
			],
		},
	});
	await flush();
	const s = manager.get("pane-1");
	expect(s?.status).toBe("attention");
	expect(s?.permission).toEqual({
		id: "41",
		title: "Write draft.md",
		toolKind: "edit",
		detail: "C:/school/draft.md",
		options: [
			{ optionId: "proceed_once", name: "Allow", kind: "allow_once" },
			{ optionId: "cancel", name: "Reject", kind: "reject_once" },
		],
	});
	// Nothing was answered on the user's behalf.
	expect(gemini.received.some((m) => m.id === 41)).toBe(false);
	expect(() =>
		manager.respondPermission("pane-1", "41", "proceed_always"),
	).toThrow("options Gemini offered");
	manager.respondPermission("pane-1", "41", "proceed_once");
	expect(gemini.received.at(-1)).toEqual({
		jsonrpc: "2.0",
		id: 41,
		result: { outcome: { outcome: "selected", optionId: "proceed_once" } },
	});
	expect(manager.get("pane-1")?.status).toBe("working");
	expect(manager.get("pane-1")?.permission).toBeUndefined();
	expect(() =>
		manager.respondPermission("pane-1", "41", "proceed_once"),
	).toThrow("no longer open");
});

test("stopping cancels the turn and answers any open permission request as cancelled", async () => {
	await start();
	manager.send("pane-1", "Run the tests");
	await flush();
	const gemini = children[0];
	gemini.send({
		id: 9,
		method: "session/request_permission",
		params: {
			toolCall: { title: "bun test" },
			options: [
				{ optionId: "proceed_once", name: "Allow", kind: "allow_once" },
			],
		},
	});
	await flush();
	manager.interrupt("pane-1");
	expect(gemini.received.slice(-2)).toEqual([
		{ jsonrpc: "2.0", id: 9, result: { outcome: { outcome: "cancelled" } } },
		{ jsonrpc: "2.0", method: "session/cancel", params: { sessionId: "s-1" } },
	]);
	gemini.send({
		id: gemini.prompts[0].id,
		result: { stopReason: "cancelled" },
	});
	await flush();
	const s = manager.get("pane-1");
	expect(s?.status).toBe("idle");
	expect(s?.turns[0]).toMatchObject({
		status: "cancelled",
		stopReason: "cancelled",
	});
	expect(calls.at(-1)?.[0]).toBe("finish");
	expect(calls.at(-1)?.[3]).toBe(false);
});

test("a process that dies mid-turn goes offline with one explanation, and can be reopened", async () => {
	await start();
	manager.send("pane-1", "Summarize");
	await flush();
	children[0].stderr.emit("data", "quota exceeded\n");
	children[0].emit("exit", 1);
	await flush();
	let s = manager.get("pane-1");
	expect(s?.status).toBe("offline");
	expect(s?.turns[0].status).toBe("failed");
	const notices = s?.items.filter((i) => i.kind === "notice") ?? [];
	expect(notices).toHaveLength(1);
	expect(notices[0]).toMatchObject({
		tone: "error",
		text: "Gemini exited with code 1. quota exceeded",
	});
	expect(() => manager.send("pane-1", "x")).toThrow("not connected");

	// Reopening loads the same conversation; the replayed copy of what is on screen is ignored.
	children.length = 0;
	nextHistory = [
		{
			sessionUpdate: "user_message_chunk",
			content: { type: "text", text: "Summarize" },
		},
	];
	s = await start();
	await flush();
	expect(children[0].received[2]).toMatchObject({
		method: "session/load",
		params: { sessionId: "s-1", cwd: "C:/school" },
	});
	expect(s.status).toBe("idle");
	expect(
		manager.get("pane-1")?.items.filter((i) => i.kind === "user"),
	).toHaveLength(1);
});

test("a restored pane rebuilds its transcript from history, and one conversation never opens twice", async () => {
	await start("saved-1");
	children[0].update(
		{
			sessionUpdate: "user_message_chunk",
			content: { type: "text", text: "Earlier question" },
		},
		"saved-1",
	);
	children[0].update(
		{
			sessionUpdate: "agent_message_chunk",
			content: { type: "text", text: "Earlier answer" },
		},
		"saved-1",
	);
	await flush();
	const s = manager.get("pane-1");
	expect(s?.sessionId).toBe("saved-1");
	expect(
		s?.items.map((i) => [
			i.kind,
			"text" in i ? i.text : "",
			i.kind === "notice" ? "" : i.turnId,
		]),
	).toEqual([
		["user", "Earlier question", undefined],
		["assistant", "Earlier answer", undefined],
	]);
	await expect(start("saved-1", "pane-2")).rejects.toThrow(
		"already open in another pane",
	);
});

test("refuses unexpected agent requests and reports a missing CLI plainly", async () => {
	await start();
	children[0].send({
		id: 5,
		method: "fs/read_text_file",
		params: { path: "C:/secret" },
	});
	await flush();
	expect(children[0].received.at(-1)).toMatchObject({
		id: 5,
		error: { code: -32601 },
	});

	const missing = new GeminiSessionManager({
		resolve: () => null,
		spawn: () => {
			throw new Error("should not spawn");
		},
		events: {
			open() {},
			bind() {},
			work() {},
			finish() {},
			status() {},
			close() {},
		},
	});
	const s = await missing.start({ key: "k", cwd: "C:/x" });
	expect(s.status).toBe("offline");
	expect(s.error).toContain("Antigravity CLI");
});

test("closing for good stops the process and forgets the session", async () => {
	await start();
	manager.close("pane-1", true);
	expect(children[0].killed).toBe(true);
	expect(manager.get("pane-1")).toBeUndefined();
	expect(calls.at(-1)).toEqual(["close", "pane-1"]);
});

test("first sign-in waits for the user, enforces personal OAuth and rejects unpublished models", async () => {
	remembered = false;
	expect((await start()).status).toBe("auth-required");
	expect(children[0].received.map((m) => m.method)).toEqual(["initialize"]);
	await manager.signIn("pane-1");
	expect(manager.get("pane-1")?.status).toBe("idle");
	expect(children[0].received[1].params?.methodId).toBe("oauth-personal");
	await expect(manager.setOption("pane-1", "model", "absent")).rejects.toThrow(
		"offered by your Google account",
	);
	await manager.setOption("pane-1", "model", "available");
	expect(children[0].received.at(-1)).toMatchObject({
		method: "session/set_config_option",
		params: { sessionId: "s-1", configId: "model", value: "available" },
	});
});
test("image-only turns stream ACP images and retain only a small thumbnail in transcript snapshots", async () => {
	await start();
	manager.send("pane-1", "", [
		{
			name: "test.png",
			mediaType: "image/png",
			data: "aGVsbG8=",
			thumbnail: "data:image/png;base64,AA==",
		},
	]);
	await flush();
	expect(children[0].prompts[0].params?.prompt).toEqual([
		{ type: "image", mimeType: "image/png", data: "aGVsbG8=" },
	]);
	expect(manager.get("pane-1")?.items[0]).toMatchObject({
		images: [{ name: "test.png", source: "data:image/png;base64,AA==" }],
	});
});
