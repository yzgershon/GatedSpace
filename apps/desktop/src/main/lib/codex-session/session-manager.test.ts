import { afterEach, describe, expect, test } from "bun:test";
import {
	normalizeCodexItem,
	record,
} from "../../../shared/codex-session/types";
import { agentBrowserService } from "../browser/agent-browser-service";
import { sessionEvents } from "../notifications/session-events";
import { SessionNameStore } from "../session-names/store";
import { CodexSessionManager } from "./session-manager";
import { CodexRpcError, CodexTransport } from "./transport";

class FakeTransport extends CodexTransport {
	calls: Array<{ method: string; params: Record<string, unknown> }> = [];
	replies: Array<{ id: string | number; result: unknown }> = [];
	legacy = false;
	notImplemented = false;
	notLoadedRead = false;
	failSend = false;
	sendGate?: Promise<void>;
	active = false;
	models62 = false;
	astra63?: "visible" | "hidden";
	historyEntries?: unknown[];
	historyFailureCursor?: string;
	steerFailure?: () => void;
	async request(method: string, params: unknown = {}): Promise<unknown> {
		const p = record(params);
		this.calls.push({ method, params: p });
		if (method === "turn/steer") this.steerFailure?.();
		if (method === "thread/read" && this.notLoadedRead && !p.includeTurns)
			throw new CodexRpcError("thread not loaded: saved", -32000);
		if (method === "project/list")
			return {
				data: [{ id: "workspace-project", roots: [{ path: "/workspace" }] }],
			};
		if (method === "model/list")
			return {
				data: [
					...(this.models62
						? ["astra", "sol"].map((family) => ({
								id: `gpt-6.2-${family}`,
								model: `gpt-6.2-${family}`,
								displayName: `GPT-6.2 ${family}`,
								defaultReasoningEffort: "low",
								supportedReasoningEfforts: [
									"low",
									"medium",
									"high",
									"xhigh",
									"max",
									"ultra",
								].map((reasoningEffort) => ({ reasoningEffort })),
							}))
						: []),
					{
						id: "astra",
						model: "gpt-6-astra",
						displayName: "Astra",
						defaultReasoningEffort: "medium",
						supportedReasoningEfforts: [
							{ reasoningEffort: "low" },
							{ reasoningEffort: "medium" },
							{ reasoningEffort: "xhigh" },
						],
					},
					...(this.astra63
						? [
								{
									model: "gpt-6.3-astra",
									hidden: this.astra63 === "hidden",
									defaultReasoningEffort: "medium",
									supportedReasoningEfforts: [{ reasoningEffort: "xhigh" }],
								},
							]
						: []),
				],
			};
		if (
			method === "thread/start" ||
			method === "thread/resume" ||
			method === "thread/fork" ||
			method === "thread/read"
		)
			return {
				model: typeof p.model === "string" ? p.model : "gpt-6-astra",
				reasoningEffort: "medium",
				thread: {
					id: method === "thread/fork" ? "fork-id" : "original-id",
					cwd: "/workspace",
					status: { type: this.active ? "active" : "idle" },
					turns: [
						{
							id: "old-turn",
							items: [
								{
									id: "legacy-message",
									type: "agentMessage",
									text: "Legacy history",
								},
							],
						},
					],
				},
			};
		if (method === "thread/items/list") {
			if (this.notImplemented)
				throw new CodexRpcError(
					"thread/items/list is not supported yet",
					-32000,
				);
			if (this.legacy) throw new CodexRpcError("Unknown method", -32601);
			if (p.cursor === this.historyFailureCursor && p.cursor)
				throw new Error("History request failed");
			if (this.historyEntries) {
				const offset = Number(p.cursor ?? 0);
				const end = offset + Math.min(100, Number(p.limit));
				return {
					data: this.historyEntries.slice(offset, end),
					nextCursor: end < this.historyEntries.length ? String(end) : null,
				};
			}
			return {
				data: [
					{
						turnId: "old-turn",
						item: {
							id: p.cursor ? "earlier" : "recent",
							type: "agentMessage",
							text: p.cursor ? "Earlier history" : "Recent history",
						},
					},
				],
				nextCursor: p.cursor ? null : "page2",
			};
		}
		if (method === "turn/start") {
			await this.sendGate;
			if (this.failSend) throw new Error("Model unavailable");
			return { turn: { id: "turn-id" } };
		}
		return {};
	}
	respond(id: string | number, result: unknown) {
		this.replies.push({ id, result });
	}
	reject(id: string | number, message: string) {
		this.replies.push({ id, result: { error: message } });
	}
}

const managers: CodexSessionManager[] = [];
const fixture = () => {
	const transport = new FakeTransport();
	const names = new SessionNameStore({
		load: () => ({ names: {}, aliases: {} }),
		save: () => {},
		legacy: () => null,
		mirror: () => {},
		generate: async () => null,
	});
	const manager = new CodexSessionManager(transport, names);
	managers.push(manager);
	return { manager, transport, names };
};

test("a linked Codex mode change stays in this idle thread and plan drops full access", async () => {
	const { manager, transport } = fixture();
	const key = "linked-mode";
	const state = await manager.start({ key, cwd: "/workspace" });
	const id = state.threadId;
	const calls = transport.calls.length;
	manager.setLinkedMode(key, "full-access");
	const stamp = state.linkedModeChange;
	expect(stamp).toBeTruthy();
	expect(state.permission).toBe("full-access");
	manager.setLinkedMode(key, "plan");
	expect(state.linkedModeChange).not.toBe(stamp);
	expect(state).toMatchObject({
		permission: "default",
		plan: true,
		threadId: id,
	});
	manager.setLinkedMode(key, "default");
	expect(state.plan).toBe(false);
	expect(transport.calls).toHaveLength(calls);
	state.status = "working";
	expect(() => manager.setLinkedMode(key, "full-access")).toThrow();
	state.status = "idle";
	state.approvals.push({ id: "pending" } as (typeof state.approvals)[number]);
	expect(() => manager.setLinkedMode(key, "full-access")).toThrow();
	expect(state.permission).toBe("default");
	expect(state.approvals).toHaveLength(1);
});

test("compaction starts and settles a single activity in its own turn", async () => {
	const { manager, transport } = fixture();
	const key = "compact-pane";
	await manager.start({ key, cwd: "/workspace" });
	await manager.command(key, "compact");
	const params = { threadId: "original-id", turnId: "compact-turn" };
	const item = { id: "cut", type: "contextCompaction" };
	const notify = (method: string, fields: object) =>
		transport.emit("notification", {
			method,
			params: { ...params, ...fields },
		});
	const activity = () =>
		manager.get(key)?.items.filter((entry) => entry.id === item.id);
	notify("turn/started", { turn: { id: params.turnId } });
	notify("item/started", { item });
	expect(activity()?.[0]).toMatchObject({
		status: "inProgress",
		activityType: "contextCompaction",
	});
	notify("thread/compacted", { turnId: "previous-turn" });
	expect(activity()?.[0].status).toBe("inProgress");
	notify("thread/compacted", {});
	expect(activity()?.[0].status).toBe("completed");
	notify("item/completed", { item });
	notify("turn/completed", {
		turn: { id: params.turnId, status: "completed" },
	});
	expect(activity()).toHaveLength(1);
	expect(manager.get(key)?.status).toBe("idle");
});

test("refresh discovers GPT-6.2 from the native catalog without hardcoded effort levels", async () => {
	const { manager, transport } = fixture();
	expect((await manager.models()).some((m) => m.id === "gpt-6.2-astra")).toBe(
		false,
	);
	transport.models62 = true;
	for (const family of ["astra", "sol"]) {
		expect(
			(await manager.models()).find((m) => m.id === `gpt-6.2-${family}`),
		).toMatchObject({
			defaultEffort: "low",
			efforts: ["low", "medium", "high", "xhigh", "max", "ultra"],
		});
	}
});

test.each([
	["visible", undefined, "gpt-6.3-astra"],
	["hidden", undefined, "gpt-6-astra"],
	["visible", "gpt-6.2-sol", "gpt-6.2-sol"],
] as const)("new pane with Astra 6.3 %s and model %s starts on %s", async (visibility, model, expected) => {
	const { manager, transport } = fixture();
	transport.models62 = true;
	transport.astra63 = visibility;
	const state = await manager.start({ key: "new", cwd: "/workspace", model });
	expect(state.model).toBe(expected);
	expect(
		transport.calls.find((c) => c.method === "thread/start")?.params.model,
	).toBe(expected);
});

test.each([
	"gpt-6-astra",
	"gpt-6.2-astra",
	"gpt-6.2-sol",
])("saved model and effort override global defaults on resume: %s", async (model) => {
	const { manager, transport } = fixture();
	transport.models62 = true;
	const state = await manager.start({
		key: "preferences",
		cwd: "/workspace",
		resumeSessionId: "original-id",
		model,
		effort: "medium",
	});
	expect(state.model).toBe(model);
	expect(state.effort).toBe("medium");
	expect(
		transport.calls.find((c) => c.method === "thread/resume")?.params,
	).toMatchObject({
		threadId: "original-id",
		model,
		config: { model_reasoning_effort: "medium" },
	});
	expect(
		transport.calls.some(
			(c) =>
				c.method === "thread/fork" ||
				c.method === "thread/compact/start" ||
				c.method === "turn/start",
		),
	).toBe(false);
	await manager.send({
		key: "preferences",
		text: "Continue",
		model,
		effort: "xhigh",
		permission: "read-only",
	});
	expect(
		transport.calls.find((c) => c.method === "turn/start")?.params,
	).toMatchObject({
		model,
		effort: "xhigh",
		collaborationMode: { settings: { model, reasoning_effort: "xhigh" } },
	});
});

test("a resumed conversation without an explicit model does not inherit the new-thread fallback", async () => {
	const { manager, transport } = fixture();
	transport.astra63 = "visible";
	await manager.start({
		key: "no-preferences",
		cwd: "/workspace",
		resumeSessionId: "original-id",
	});
	expect(
		transport.calls.find((c) => c.method === "thread/resume")?.params,
	).not.toHaveProperty("model");
});

test("a pane rename refreshes live Codex state and the CLI's saved title", async () => {
	const { manager, transport, names } = fixture();
	const state = await manager.start({ key: "rename-pane", cwd: "/workspace" });
	names.rename({ provider: "codex", key: "rename-pane" }, "Fix session titles");
	expect(manager.get("rename-pane")?.title).toBe("Fix session titles");
	expect(
		transport.calls.some(
			(call) =>
				call.method === "thread/name/set" &&
				call.params.threadId === state.threadId &&
				call.params.name === "Fix session titles",
		),
	).toBe(true);
	transport.emit("notification", {
		method: "thread/name/updated",
		params: { threadId: state.threadId, threadName: "First prompt copied" },
	});
	expect(manager.get("rename-pane")?.title).toBe("Fix session titles");
});
afterEach(() => {
	for (const manager of managers.splice(0)) manager.dispose();
});

const caliperQuestion = {
	id: "caliper-question",
	type: "agentMessage",
	text: "Have you taken any caliper measurements yet? If so, paste them here and I’ll use them in the Blender model.\n\n- Not yet—use the existing geometry for now\n- Yes—I have measurements to provide",
};

test.each([
	false,
	true,
])("imported desktop questions recover on reconnect without resurrecting dismissed replies (dismissed=%s)", async (dismissed) => {
	const { manager, transport } = fixture();
	transport.historyEntries = [
		{ turnId: "imported-turn", item: caliperQuestion },
	];
	const input = {
		key: "desktop-import",
		cwd: "/workspace",
		resumeSessionId: "original-id",
	};
	const first = await manager.start(input);
	expect(first.approvals).toHaveLength(1);
	if (dismissed) await manager.answer(input.key, first.approvals[0].id, false);
	transport.emit("disconnected", new Error("Connection dropped"));
	const restored = await manager.start(input);
	expect(restored.approvals).toHaveLength(dismissed ? 0 : 1);
	const resume = transport.calls.find((c) => c.method === "thread/resume");
	expect(resume?.params.developerInstructions).toContain(
		'gatedspace_browser.request_user_input_async MCP tool with session="codex:desktop-import"',
	);
	expect(resume?.params.config).toMatchObject({
		"features.default_mode_request_user_input": true,
	});
	expect(
		transport.calls.filter((c) => /turn\/(start|steer)/.test(c.method)),
	).toHaveLength(0);
	if (!dismissed) {
		await manager.answer(input.key, restored.approvals[0].id, true, {
			"0": "Not yet—use the existing geometry for now",
		});
		expect(transport.calls.at(-1)).toMatchObject({
			method: "turn/start",
			params: {
				input: [
					{
						text: "Question: Have you taken any caliper measurements yet? If so, paste them here and I’ll use them in the Blender model.\nAnswer: Not yet—use the existing geometry for now",
					},
				],
			},
		});
	}
});

test.each([
	"completed",
	"interrupted",
	"failed",
])("streamed question recovery waits for a successful turn completion (%s)", async (status) => {
	const { manager, transport } = fixture();
	const state = await manager.start({ key: "streamed", cwd: "/workspace" });
	transport.emit("notification", {
		method: "turn/started",
		params: { threadId: state.threadId, turn: { id: "stream-turn" } },
	});
	transport.emit("notification", {
		method: "item/agentMessage/delta",
		params: {
			threadId: state.threadId,
			turnId: "stream-turn",
			itemId: caliperQuestion.id,
			delta: caliperQuestion.text,
		},
	});
	expect(state.approvals).toHaveLength(0);
	const event = {
		method: "turn/completed",
		params: {
			threadId: state.threadId,
			turn: { id: "stream-turn", status, items: [] },
		},
	};
	transport.emit("notification", event);
	transport.emit("notification", event);
	expect(state.approvals).toHaveLength(status === "completed" ? 1 : 0);
	expect(
		transport.calls.filter((c) => /turn\/(start|steer)/.test(c.method)),
	).toHaveLength(0);
});

describe("native Codex session lifecycle", () => {
	test("an async reply appears before the RPC returns and its echo keeps the original position", async () => {
		const { manager, transport } = fixture();
		const state = await manager.start({ key: "order", cwd: "/workspace" });
		const notify = (item: unknown) =>
			transport.emit("notification", {
				method: "item/completed",
				params: { threadId: state.threadId, turnId: "one", item },
			});
		transport.emit("notification", {
			method: "turn/started",
			params: { threadId: state.threadId, turn: { id: "one" } },
		});
		notify({
			id: "before",
			type: "agentMessage",
			text: "Checking",
			phase: "commentary",
		});
		const id =
			transport.askUser?.({
				session: "codex:order",
				questions: [{ title: "Which one?", options: ["Both"] }],
			}) ?? "";
		const text = "Question: Which one?\nAnswer: Both";
		transport.steerFailure = () => {
			expect(state.items.at(-1)).toMatchObject({
				kind: "user",
				text,
				turnId: "one",
				pendingQuestionId: id,
			});
			notify({
				id: "after",
				type: "agentMessage",
				text: "Checking both",
				phase: "commentary",
			});
			notify({
				id: "echo",
				type: "userMessage",
				content: [{ type: "text", text }],
			});
		};
		await manager.answer("order", id, true, { "0": "Both" });
		expect(state.items.map((item) => item.id)).toEqual([
			"before",
			"echo",
			"after",
		]);
		expect(state.items.some((item) => item.pendingQuestionId)).toBe(false);
		expect(state.approvals).toHaveLength(0);
	});

	test("a secret native answer is returned to the request but never appended to history", async () => {
		const { manager, transport } = fixture();
		const state = await manager.start({ key: "private", cwd: "/workspace" });
		transport.emit("request", {
			id: 33,
			method: "item/tool/requestUserInput",
			params: {
				threadId: state.threadId,
				turnId: "private-turn",
				questions: [
					{ id: "private", question: "Private input", isSecret: true },
				],
			},
		});
		manager.answer("private", "number:33", true, {
			private: "sensitive value",
		});
		expect(transport.replies).toHaveLength(1);
		expect(JSON.stringify(state)).not.toContain("sensitive value");
	});

	test("GatedSpace async answers steer active work, survive completion and retain failed answers for retry", async () => {
		const { manager, transport } = fixture();
		const state = await manager.start({ key: "async", cwd: "/workspace" });
		const start = () =>
			transport.emit("notification", {
				method: "turn/started",
				params: {
					threadId: state.threadId,
					turn: { id: "active", status: "inProgress" },
				},
			});
		const complete = () =>
			transport.emit("notification", {
				method: "turn/completed",
				params: {
					threadId: state.threadId,
					turn: { id: "active", status: "completed" },
				},
			});
		start();
		const ask = () =>
			transport.askUser?.({
				session: "codex:async",
				questions: [{ title: "Which color?", options: ["Teal", "Amber"] }],
			}) ?? "";
		const id = ask();
		await manager.answer("async", id, true, { "0": "Teal" });
		expect(transport.calls.at(-1)).toMatchObject({
			method: "turn/steer",
			params: {
				expectedTurnId: "active",
				input: [{ type: "text", text: "Question: Which color?\nAnswer: Teal" }],
			},
		});
		expect(state.status).toBe("working");
		expect(state.approvals).toHaveLength(0);
		const later = ask();
		complete();
		expect(state.approvals).toHaveLength(1);
		await manager.answer("async", later, true, { "0": "Custom color" });
		expect(state.items.at(-1)).toMatchObject({
			turnId: "turn-id",
			text: "Question: Which color?\nAnswer: Custom color",
		});
		expect(transport.calls.at(-1)?.method).toBe("turn/start");
		expect(transport.calls.at(-1)?.params).not.toHaveProperty("approvalPolicy");
		start();
		const retry = ask();
		transport.steerFailure = () => {
			throw new Error("Connection dropped");
		};
		await expect(
			manager.answer("async", retry, true, { "0": "Teal" }),
		).rejects.toThrow("Connection dropped");
		expect(state.approvals).toHaveLength(1);
		expect(state.items.filter((i) => i.kind === "user")).toHaveLength(2);
		expect(state.items.some((i) => i.pendingQuestionId)).toBe(false);
		transport.steerFailure = () => {
			complete();
			throw new Error("No active turn");
		};
		await manager.answer("async", retry, true, { "0": "Teal" });
		expect(state.items.filter((i) => i.kind === "user")).toHaveLength(3);
		expect(state.items.at(-1)?.turnId).toBe("turn-id");
		expect(transport.calls.at(-1)?.method).toBe("turn/start");
		expect(state.approvals).toHaveLength(0);
		expect(() =>
			transport.askUser?.({
				session: "codex:unknown",
				questions: [{ title: "Question" }],
			}),
		).toThrow();
	});
	test("resume restores only the latest unanswered choice question", async () => {
		for (const answered of [false, true]) {
			const { manager, transport } = fixture();
			const question = {
				turnId: "old-turn",
				item: {
					id: "question",
					type: "agentMessage",
					text: "Which format?\n- Widescreen\n- Vertical",
				},
			};
			transport.historyEntries = answered
				? [
						{
							turnId: "next-turn",
							item: {
								id: "reply",
								type: "userMessage",
								content: [{ type: "text", text: "Widescreen" }],
							},
						},
						question,
					]
				: [question];
			const state = await manager.start({
				key: "restored",
				cwd: "/workspace",
				resumeSessionId: "original-id",
			});
			expect(state.approvals).toHaveLength(answered ? 0 : 1);
			expect(
				transport.calls.some(
					(c) => c.method === "turn/start" || c.method === "turn/steer",
				),
			).toBe(false);
		}
	});
	test("plain-text choice questions become clickable, survive completion and send only the clicked reply", async () => {
		const { manager, transport } = fixture();
		const state = await manager.start({ key: "choice", cwd: "/workspace" });
		transport.emit("notification", {
			method: "turn/started",
			params: {
				threadId: state.threadId,
				turn: { id: "choose-turn", status: "inProgress" },
			},
		});
		const item = {
			id: "choice-text",
			type: "agentMessage",
			text: "I recommend widescreen.\n\nWhich format do you want?\n- Widescreen 16:9\n- Vertical 9:16 like Filtrsoft",
		};
		const event = {
			method: "item/completed",
			params: { threadId: state.threadId, turnId: "choose-turn", item },
		};
		transport.emit("notification", event);
		transport.emit("notification", event);
		expect(state.approvals).toHaveLength(1);
		expect(state.approvals[0]).toMatchObject({
			sourceItemId: "choice-text",
			isBlocking: false,
			questions: [
				{ options: ["Widescreen 16:9", "Vertical 9:16 like Filtrsoft"] },
			],
		});
		expect(
			transport.calls.filter((c) => c.method === "turn/steer"),
		).toHaveLength(0);
		transport.emit("notification", {
			method: "turn/completed",
			params: {
				threadId: state.threadId,
				turn: { id: "choose-turn", status: "completed", items: [item] },
			},
		});
		const id = state.approvals[0].id;
		await manager.answer("choice", id, true, {
			"0": "Vertical 9:16 like Filtrsoft",
		});
		expect(transport.calls.at(-1)).toMatchObject({
			method: "turn/start",
			params: {
				input: [
					{
						text: "Question: Which format do you want?\nAnswer: Vertical 9:16 like Filtrsoft",
					},
				],
			},
		});
		expect(state.approvals).toHaveLength(0);
		expect(() =>
			manager.answer("choice", id, true, { "0": "Widescreen 16:9" }),
		).toThrow("no longer pending");
	});
	test("structured question supersedes inferred choices; dismissing inference sends nothing", async () => {
		const { manager, transport } = fixture();
		const state = await manager.start({ key: "fallback", cwd: "/workspace" });
		transport.emit("notification", {
			method: "turn/started",
			params: {
				threadId: state.threadId,
				turn: { id: "t", status: "inProgress" },
			},
		});
		const emit = (id: string) =>
			transport.emit("notification", {
				method: "item/completed",
				params: {
					threadId: state.threadId,
					turnId: "t",
					item: {
						id,
						type: "agentMessage",
						text: "Which layout?\n- Wide\n- Tall",
					},
				},
			});
		emit("first");
		const dismissed = state.approvals[0].id;
		await manager.answer("fallback", dismissed, false);
		expect(state.approvals).toHaveLength(0);
		expect(
			transport.calls.filter((c) => c.method === "turn/steer"),
		).toHaveLength(0);
		emit("second");
		const replaced = state.approvals[0].id;
		transport.askUser?.({
			session: "codex:fallback",
			questions: [{ title: "Which layout?", options: ["Wide", "Tall"] }],
		});
		expect(state.approvals).toHaveLength(1);
		expect(state.approvals[0].sourceItemId).toBeUndefined();
		expect(() =>
			manager.answer("fallback", replaced, true, { "0": "Wide" }),
		).toThrow("no longer pending");
	});
	test("native questions can be dismissed without an answer or permission grant", async () => {
		const { manager, transport } = fixture();
		const state = await manager.start({ key: "dismiss", cwd: "/workspace" });
		transport.emit("request", {
			id: 71,
			method: "item/tool/requestUserInput",
			params: {
				threadId: state.threadId,
				questions: [{ id: "choice", question: "Which?", options: [] }],
			},
		});
		transport.emit("request", {
			id: 72,
			method: "item/commandExecution/requestApproval",
			params: { threadId: state.threadId },
		});
		await manager.answer("dismiss", "number:71", false, {
			choice: "Do not send this draft",
		});
		expect(transport.replies).toEqual([{ id: 71, result: { answers: {} } }]);
		expect(state.approvals.map((a) => a.id)).toEqual(["number:72"]);
		expect(() => manager.answer("dismiss", "number:71", false)).toThrow(
			"no longer pending",
		);
	});
	test("async dismissal notifies the agent without fabricating an answer", async () => {
		const { manager, transport } = fixture();
		const state = await manager.start({
			key: "dismiss-async",
			cwd: "/workspace",
		});
		transport.emit("notification", {
			method: "turn/started",
			params: {
				threadId: state.threadId,
				turn: { id: "t", status: "inProgress" },
			},
		});
		transport.askUser?.({
			session: "codex:dismiss-async",
			questions: [{ title: "Which color?", options: ["Blue"] }],
		});
		const id = state.approvals[0].id;
		await manager.answer(state.key, id, false);
		expect(state.approvals).toHaveLength(0);
		const payload = JSON.stringify(
			transport.calls.find((c) => c.method === "turn/steer")?.params.input,
		);
		expect(payload).toContain("dismissed");
		expect(payload).toContain("not approval");
		expect(payload).not.toContain("Answer: Blue");
	});
	test("main composer steers through a pending question; failures preserve it and permissions stay pending", async () => {
		const { manager, transport } = fixture();
		const state = await manager.start({ key: "compose", cwd: "/workspace" });
		transport.emit("notification", {
			method: "turn/started",
			params: {
				threadId: state.threadId,
				turn: { id: "t", status: "inProgress" },
			},
		});
		transport.emit("request", {
			id: 71,
			method: "item/tool/requestUserInput",
			params: {
				threadId: state.threadId,
				questions: [{ id: "choice", question: "Which?" }],
			},
		});
		transport.emit("request", {
			id: 72,
			method: "item/commandExecution/requestApproval",
			params: { threadId: state.threadId },
		});
		const prompt = {
			key: state.key,
			text: "Work on the other file first",
			model: "gpt-6-astra",
			effort: "high",
			permission: "default" as const,
		};
		transport.steerFailure = () => {
			throw new Error("Connection interrupted");
		};
		await expect(manager.send(prompt)).rejects.toThrow(
			"Connection interrupted",
		);
		expect(state.approvals).toHaveLength(2);
		expect(transport.replies).toHaveLength(0);
		transport.steerFailure = undefined;
		await manager.send(prompt);
		expect(state.approvals.map((a) => a.id)).toEqual(["number:72"]);
		expect(transport.replies).toEqual([{ id: 71, result: { answers: {} } }]);
		expect(state.items.filter((i) => i.text === prompt.text)).toHaveLength(1);
	});
	test("completed async questions survive a failed new prompt and clear on a successful send", async () => {
		const { manager, transport } = fixture();
		const state = await manager.start({
			key: "idle-question",
			cwd: "/workspace",
		});
		transport.emit("notification", {
			method: "turn/started",
			params: {
				threadId: state.threadId,
				turn: { id: "t", status: "inProgress" },
			},
		});
		transport.askUser?.({
			session: "codex:idle-question",
			questions: [{ title: "Which color?" }],
		});
		const id = state.approvals[0].id;
		transport.emit("notification", {
			method: "turn/completed",
			params: {
				threadId: state.threadId,
				turn: { id: "t", status: "completed" },
			},
		});
		const prompt = {
			key: state.key,
			text: "Use the existing colors",
			model: "gpt-6-astra",
			effort: "high",
			permission: "default" as const,
		};
		transport.failSend = true;
		await expect(manager.send(prompt)).rejects.toThrow("Model unavailable");
		expect(state.approvals.map((a) => a.id)).toEqual([id]);
		transport.failSend = false;
		await manager.send(prompt);
		expect(state.approvals).toHaveLength(0);
		expect(transport.replies).toHaveLength(0);
	});
	test("async questions survive completion, validate answers and resolve exactly once", async () => {
		const { manager, transport } = fixture();
		const state = await manager.start({ key: "question", cwd: "/workspace" });
		const message = {
			id: 71,
			method: "item/tool/requestUserInput",
			params: {
				threadId: state.threadId,
				turnId: "turn",
				isBlocking: false,
				questions: [
					{
						id: "color",
						question: "Which color?",
						options: [
							{ label: "Teal", description: "Use teal" },
							{ label: "Amber" },
						],
					},
				],
			},
		};
		transport.emit("request", message);
		transport.emit("request", message);
		expect(state.approvals).toHaveLength(1);
		expect(state.approvals[0]).toMatchObject({
			isBlocking: false,
			questions: [
				{
					id: "color",
					question: "Which color?",
					options: ["Teal", "Amber"],
					descriptions: ["Use teal", ""],
				},
			],
		});
		transport.emit("notification", {
			method: "turn/completed",
			params: {
				threadId: state.threadId,
				turn: { id: "turn", status: "completed" },
			},
		});
		expect(state.approvals).toHaveLength(1);
		expect(() => manager.answer("question", "number:71", true, {})).toThrow(
			"Answer each",
		);
		expect(() =>
			manager.answer("question", "number:71", true, {
				color: "Teal",
				unknown: "bad",
			}),
		).toThrow("Answer each");
		expect(() =>
			manager.answer("another-pane", "number:71", true, { color: "Teal" }),
		).toThrow("no longer pending");
		expect(transport.replies).toHaveLength(0);
		manager.answer("question", "number:71", true, { color: "Custom response" });
		expect(state.items.at(-1)).toMatchObject({
			kind: "user",
			turnId: "turn",
			text: "Question: Which color?\nAnswer: Custom response",
		});
		expect(transport.replies).toEqual([
			{
				id: 71,
				result: { answers: { color: { answers: ["Custom response"] } } },
			},
		]);
		expect(state.approvals).toHaveLength(0);
		expect(() =>
			manager.answer("question", "number:71", true, { color: "Teal" }),
		).toThrow("no longer pending");
		transport.emit("request", { ...message, id: 72 });
		transport.emit("notification", {
			method: "serverRequest/resolved",
			params: { threadId: state.threadId, requestId: 72 },
		});
		expect(state.approvals).toHaveLength(0);
		expect(() =>
			manager.answer("question", "number:72", true, { color: "Teal" }),
		).toThrow("no longer pending");
	});
	test("optimistic image previews survive a text-only echo and arbitrary attachments are refused", async () => {
		const { manager, transport } = fixture();
		const state = await manager.start({ key: "image-echo", cwd: "/workspace" });
		await manager.send({
			key: "image-echo",
			text: "Screenshot",
			images: ["data:image/png;base64,YWJj"],
			model: "gpt-6-astra",
			effort: "xhigh",
			permission: "default",
		});
		expect(state.items[0].images).toEqual(["data:image/png;base64,YWJj"]);
		transport.emit("notification", {
			method: "item/completed",
			params: {
				threadId: state.threadId,
				turnId: "turn-id",
				item: {
					id: "echo",
					type: "userMessage",
					content: [{ type: "text", text: "Screenshot" }],
				},
			},
		});
		expect(state.items).toHaveLength(1);
		expect(state.items[0].images).toEqual(["data:image/png;base64,YWJj"]);
		await expect(manager.attachment("image-echo", "echo", 0)).rejects.toThrow();
		await expect(
			manager.attachment("image-echo", "C:/sensitive.png", 0),
		).rejects.toThrow();
	});
	test("turn diffs remain scoped to their task across completion and late events", async () => {
		const { manager, transport } = fixture();
		const state = await manager.start({ key: "review", cwd: "/workspace" });
		for (const [turnId, diff] of [
			["first", "first patch"],
			["second", "second patch"],
		]) {
			transport.emit("notification", {
				method: "turn/started",
				params: {
					threadId: state.threadId,
					turn: { id: turnId, status: "inProgress" },
				},
			});
			transport.emit("notification", {
				method: "turn/diff/updated",
				params: { threadId: state.threadId, turnId, diff },
			});
			transport.emit("notification", {
				method: "turn/completed",
				params: {
					threadId: state.threadId,
					turn: { id: turnId, status: "completed" },
				},
			});
		}
		transport.emit("notification", {
			method: "turn/diff/updated",
			params: {
				threadId: state.threadId,
				turnId: "first",
				diff: "final first patch",
			},
		});
		expect(state.turns?.find((t) => t.id === "first")).toMatchObject({
			status: "completed",
			diff: "final first patch",
		});
		expect(state.turns?.find((t) => t.id === "second")).toMatchObject({
			status: "completed",
			diff: "second patch",
		});
		expect(state.status).toBe("idle");
	});
	test("a late start acknowledgement cannot reopen a completed turn", async () => {
		const { manager, transport } = fixture();
		const state = await manager.start({ key: "late", cwd: "/workspace" });
		let release = () => {};
		transport.sendGate = new Promise<void>((resolve) => {
			release = resolve;
		});
		const sent = manager.send({
			key: "late",
			text: "hello",
			model: "gpt-6-astra",
			effort: "xhigh",
			permission: "default",
		});
		for (const method of ["turn/started", "turn/completed"]) {
			transport.emit("notification", {
				method,
				params: {
					threadId: state.threadId,
					turn: {
						id: "turn-id",
						status: method.endsWith("completed") ? "completed" : "inProgress",
					},
				},
			});
		}
		release();
		await sent;
		expect(state.status).toBe("idle");
		expect(state.turnId).toBeNull();
		expect(state.turns?.[0].status).toBe("completed");
		expect(state.items[0].turnId).toBe("turn-id");
	});
	test("shows the prompt before acknowledgement and reconciles delayed server echoes once", async () => {
		const { manager, transport } = fixture();
		await manager.start({ key: "optimistic", cwd: "/workspace" });
		let release = () => {};
		transport.sendGate = new Promise<void>((resolve) => {
			release = resolve;
		});
		const sent = manager.send({
			key: "optimistic",
			text: "Keep this prompt visible",
			model: "gpt-6-astra",
			effort: "xhigh",
			permission: "default",
		});
		expect(manager.get("optimistic")?.items.map((i) => i.text)).toEqual([
			"Keep this prompt visible",
		]);
		expect(manager.get("optimistic")?.status).toBe("working");
		release();
		await sent;
		const params = {
			threadId: "original-id",
			turnId: "turn-id",
			item: {
				id: "server-user",
				type: "userMessage",
				content: [{ type: "text", text: "Keep this prompt visible" }],
			},
		};
		transport.emit("notification", { method: "item/started", params });
		transport.emit("notification", { method: "item/completed", params });
		expect(manager.get("optimistic")?.items).toHaveLength(1);
		expect(manager.get("optimistic")?.items[0].id).toBe("server-user");
	});
	test("mobile sends steer active work with images and start normally once idle", async () => {
		const { manager, transport } = fixture();
		const state = await manager.start({
			key: "mobile-steer",
			cwd: "/workspace",
		});
		transport.emit("notification", {
			method: "turn/started",
			params: {
				threadId: state.threadId,
				turn: { id: "active", status: "inProgress" },
			},
		});
		const input = {
			key: state.key,
			text: "Use this screenshot",
			images: ["data:image/png;base64,YWJj"],
			model: state.model,
			effort: state.effort,
			permission: "default" as const,
			steerIfWorking: true,
		};
		await manager.send(input);
		expect(
			transport.calls.filter((c) => c.method === "turn/start"),
		).toHaveLength(0);
		expect(
			transport.calls.find((c) => c.method === "turn/steer")?.params,
		).toMatchObject({
			expectedTurnId: "active",
			input: [
				{ type: "text", text: input.text, text_elements: [] },
				{ type: "image", url: input.images[0] },
			],
		});
		transport.emit("notification", {
			method: "turn/completed",
			params: {
				threadId: state.threadId,
				turn: { id: "active", status: "interrupted" },
			},
		});
		await manager.send({ ...input, text: "Continue after stopping" });
		expect(
			transport.calls.filter((c) => c.method === "turn/start"),
		).toHaveLength(1);
	});
	test("queued steering reconciles an early echo and rolls back rejected delivery", async () => {
		const { manager, transport } = fixture();
		const state = await manager.start({ key: "steer", cwd: "/workspace" });
		transport.emit("notification", {
			method: "turn/started",
			params: {
				threadId: state.threadId,
				turn: { id: "active", status: "inProgress" },
			},
		});
		transport.steerFailure = () => {
			transport.emit("notification", {
				method: "item/completed",
				params: {
					threadId: state.threadId,
					turnId: "active",
					item: {
						id: "steer-echo",
						type: "userMessage",
						content: [{ type: "text", text: "Follow-up" }],
					},
				},
			});
		};
		await manager.steer({
			key: "steer",
			text: "Follow-up",
			images: ["data:image/png;base64,YWJj"],
		});
		expect(state.items.filter((item) => item.kind === "user")).toHaveLength(1);
		expect(
			state.items.find((item) => item.id === "steer-echo")?.images,
		).toEqual(["data:image/png;base64,YWJj"]);
		transport.steerFailure = () => {
			throw new Error("Turn finished");
		};
		await expect(
			manager.steer({ key: "steer", text: "Rejected" }),
		).rejects.toThrow("Turn finished");
		expect(state.items.some((item) => item.text === "Rejected")).toBe(false);
	});
	test("failed submission rolls back its local echo so retry cannot duplicate it", async () => {
		const { manager, transport } = fixture();
		await manager.start({ key: "failure", cwd: "/workspace" });
		transport.failSend = true;
		await expect(
			manager.send({
				key: "failure",
				text: "Retry me",
				model: "gpt-6-astra",
				effort: "xhigh",
				permission: "default",
			}),
		).rejects.toThrow();
		expect(manager.get("failure")?.items).toHaveLength(0);
		expect(manager.get("failure")?.status).toBe("idle");
	});
	test.each([
		["full-access", "never", "dangerFullAccess"],
		["default", "on-request", "workspaceWrite"],
		["read-only", "on-request", "readOnly"],
	] as const)("%s permissions reach the app-server", async (permission, approvalPolicy, sandboxType) => {
		const { manager, transport } = fixture();
		await manager.start({ key: "permissions", cwd: "/workspace" });
		await manager.send({
			key: "permissions",
			text: "Check permissions",
			model: "gpt-6-astra",
			effort: "xhigh",
			permission,
		});
		const turn = transport.calls.find((c) => c.method === "turn/start")?.params;
		expect(turn?.approvalPolicy).toBe(approvalPolicy);
		expect(turn?.sandboxPolicy).toMatchObject({ type: sandboxType });
	});
	test("projects and real plan/fast settings reach the app-server", async () => {
		const { manager, transport } = fixture();
		await manager.start({ key: "controls", cwd: "/workspace" });
		expect(
			transport.calls.find((c) => c.method === "thread/start")?.params
				.projectId,
		).toBe("workspace-project");
		await manager.send({
			key: "controls",
			text: "Plan this change",
			model: "gpt-6-astra",
			effort: "xhigh",
			permission: "default",
			plan: true,
			fast: true,
		});
		const turn = transport.calls.find((c) => c.method === "turn/start")?.params;
		expect(turn?.serviceTier).toBe("fast");
		expect(turn?.collaborationMode).toEqual({
			mode: "plan",
			settings: {
				model: "gpt-6-astra",
				reasoning_effort: "xhigh",
				developer_instructions: expect.stringContaining(
					'session="codex:controls"',
				),
			},
		});
		expect(turn?.approvalPolicy).toBe("on-request");
	});

	test("reconnect loads a saved thread when metadata reads require a loaded thread", async () => {
		const { manager, transport } = fixture();
		transport.notLoadedRead = true;
		const state = await manager.start({
			key: "saved",
			cwd: "/workspace",
			resumeSessionId: "saved-id",
		});
		expect(state.status).toBe("idle");
		expect(transport.calls.some((c) => c.method === "thread/resume")).toBe(
			true,
		);
	});

	test("starts at Extra High and reconnects the same saved thread after a disconnect", async () => {
		const { manager, transport } = fixture();
		const first = await manager.start({ key: "reconnect", cwd: "/workspace" });
		expect(first.effort).toBe("xhigh");
		expect(
			transport.calls.find((c) => c.method === "thread/start")?.params.config,
		).toEqual({
			model_reasoning_effort: "xhigh",
			"features.default_mode_request_user_input": true,
		});
		transport.emit("disconnected", new Error("Connection closed"));
		expect(manager.get("reconnect")?.status).toBe("error");
		const next = await manager.start({ key: "reconnect", cwd: "/workspace" });
		expect(next.status).toBe("idle");
		expect(next.threadId).toBe(first.threadId);
		expect(
			transport.calls.filter((c) => c.method === "thread/start"),
		).toHaveLength(1);
		expect(transport.calls.some((c) => c.method === "thread/resume")).toBe(
			true,
		);
	});
	test("falls back when a recognized history method is not implemented by this CLI", async () => {
		const { manager, transport } = fixture();
		transport.notImplemented = true;
		const state = await manager.start({
			key: "history",
			cwd: "/workspace",
			resumeSessionId: "saved",
		});
		expect(state.status).toBe("idle");
		expect(state.items[0]?.text).toBe("Legacy history");
	});

	test("closing while a send is starting waits for the turn ID and interrupts it", async () => {
		const { manager, transport } = fixture();
		await manager.start({ key: "a", cwd: "/workspace" });
		let accept = () => {};
		transport.sendGate = new Promise<void>((resolve) => {
			accept = resolve;
		});
		const send = manager.send({
			key: "a",
			text: "hello",
			model: "gpt-6-astra",
			effort: "low",
			permission: "default",
		});
		const close = manager.close("a");
		await Promise.resolve();
		expect(transport.calls.some((c) => c.method === "thread/unsubscribe")).toBe(
			false,
		);
		accept();
		await Promise.all([send, close]);
		expect(
			transport.calls.find((c) => c.method === "turn/interrupt")?.params.turnId,
		).toBe("turn-id");
		expect(manager.get("a")).toBeUndefined();
	});
	test("simultaneous panes cannot both resume one conversation", async () => {
		const { manager, transport } = fixture();
		const results = await Promise.allSettled(
			["a", "b"].map((key) =>
				manager.start({
					key,
					cwd: "/workspace",
					resumeSessionId: "original-id",
				}),
			),
		);
		expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
		expect(
			transport.calls.filter((c) => c.method === "thread/resume"),
		).toHaveLength(1);
	});
	test("closing during startup releases the newly created thread", async () => {
		const { manager, transport } = fixture();
		const start = manager.start({ key: "a", cwd: "/workspace" });
		await manager.close("a");
		await start;
		expect(manager.get("a")).toBeUndefined();
		expect(manager.liveIds()).toEqual([]);
		expect(transport.calls.at(-1)?.method).toBe("thread/unsubscribe");
	});
	test("a completed turn invalidates unanswered approvals", async () => {
		const { manager, transport } = fixture();
		const state = await manager.start({ key: "a", cwd: "/workspace" });
		transport.emit("request", {
			id: 9,
			method: "item/fileChange/requestApproval",
			params: { threadId: state.threadId },
		});
		transport.emit("notification", {
			method: "turn/completed",
			params: { threadId: state.threadId, turn: { status: "completed" } },
		});
		expect(() => manager.answer("a", "number:9", true)).toThrow(
			"no longer pending",
		);
		expect(transport.replies).toHaveLength(0);
	});
	test("concurrent mounts start only one thread and discover Astra", async () => {
		const { manager, transport } = fixture();
		const [a, b] = await Promise.all([
			manager.start({ key: "a", cwd: "/workspace" }),
			manager.start({ key: "a", cwd: "/workspace" }),
		]);
		expect(a.threadId).toBe(b.threadId);
		expect(
			transport.calls.filter((c) => c.method === "thread/start"),
		).toHaveLength(1);
		expect(
			transport.calls.find((c) => c.method === "thread/start")?.params.model,
		).toBe("gpt-6-astra");
	});
	test("a second pane cannot acquire the same thread, but a fork can", async () => {
		const { manager } = fixture();
		await manager.start({ key: "a", cwd: "/workspace" });
		await expect(
			manager.start({
				key: "b",
				cwd: "/workspace",
				resumeSessionId: "original-id",
			}),
		).rejects.toThrow("already open");
		const fork = await manager.start({
			key: "c",
			cwd: "/workspace",
			resumeSessionId: "original-id",
			forkSession: true,
		});
		expect(fork.threadId).toBe("fork-id");
	});
	test("active external threads require a fork", async () => {
		const { manager, transport } = fixture();
		transport.active = true;
		await expect(
			manager.start({
				key: "a",
				cwd: "/workspace",
				resumeSessionId: "original-id",
			}),
		).rejects.toThrow("another client");
		expect(transport.calls.some((c) => c.method === "thread/resume")).toBe(
			false,
		);
	});
	test("loads three capped history pages initially and per click, preserving order and newer visible items", async () => {
		const { manager, transport } = fixture();
		transport.historyEntries = Array.from({ length: 750 }, (_, i) => ({
			turnId: "old-turn",
			item: {
				id: `item-${749 - i}`,
				type: "agentMessage",
				text: `Saved message ${749 - i}`,
			},
		}));
		const state = await manager.start({
			key: "a",
			cwd: "/workspace",
			resumeSessionId: "original-id",
		});
		expect(state.items.length).toBe(300);
		expect(state.items[0].id).toBe("item-450");
		expect(state.items.at(-1)?.id).toBe("item-749");
		expect(state.historyCursor).toBe("300");
		state.items.unshift({
			id: "item-449",
			turnId: "old-turn",
			kind: "assistant",
			title: "",
			text: "Newer live content",
		});
		await manager.earlier("a");
		expect(state.items.length).toBe(600);
		expect(state.items[0].id).toBe("item-150");
		expect(state.items.find((i) => i.id === "item-449")?.text).toBe(
			"Newer live content",
		);
		expect(state.historyCursor).toBe("600");
		await manager.earlier("a");
		expect(state.items.map((i) => i.id)).toEqual(
			Array.from({ length: 750 }, (_, i) => `item-${i}`),
		);
		expect(state.historyCursor).toBeNull();
		expect(
			transport.calls.filter((c) => c.method === "thread/items/list").length,
		).toBe(8);
		await manager.earlier("a");
		expect(
			transport.calls.filter((c) => c.method === "thread/items/list").length,
		).toBe(8);
	});
	test("a failed history batch retains its cursor and messages for a safe retry", async () => {
		const { manager, transport } = fixture();
		transport.historyEntries = Array.from({ length: 650 }, (_, i) => ({
			turnId: "old-turn",
			item: {
				id: `item-${649 - i}`,
				type: "agentMessage",
				text: "Saved message",
			},
		}));
		const state = await manager.start({
			key: "a",
			cwd: "/workspace",
			resumeSessionId: "original-id",
		});
		const original = state.items;
		transport.historyFailureCursor = "400";
		await expect(manager.earlier("a")).rejects.toThrow(
			"History request failed",
		);
		expect(state.items).toBe(original);
		expect(state.historyCursor).toBe("300");
		transport.historyFailureCursor = undefined;
		await manager.earlier("a");
		expect(state.items.length).toBe(600);
		expect(state.historyCursor).toBe("600");
	});
	test("falls back for legacy CLIs only when pagination is unsupported", async () => {
		const { manager, transport } = fixture();
		transport.legacy = true;
		const state = await manager.start({
			key: "a",
			cwd: "/workspace",
			resumeSessionId: "original-id",
		});
		expect(state.items[0]?.text).toBe("Legacy history");
	});
	test("streams text and command output once, then replaces with completed items", async () => {
		const { manager, transport } = fixture();
		const state = await manager.start({ key: "a", cwd: "/workspace" });
		const notify = (method: string, params: Record<string, unknown>) =>
			transport.emit("notification", {
				method,
				params: { threadId: state.threadId, turnId: "t", ...params },
			});
		notify("item/started", {
			item: { type: "agentMessage", id: "m", text: "" },
		});
		notify("item/agentMessage/delta", { itemId: "m", delta: "Hello" });
		expect(state.items[0]?.text).toBe("Hello");
		notify("item/completed", {
			item: { type: "agentMessage", id: "m", text: "Hello world" },
		});
		expect(state.items).toHaveLength(1);
		expect(state.items[0]?.text).toBe("Hello world");
		notify("item/started", {
			item: {
				type: "commandExecution",
				id: "c",
				command: "pwd",
				aggregatedOutput: "",
			},
		});
		notify("item/commandExecution/outputDelta", {
			itemId: "c",
			delta: "/workspace",
		});
		expect(state.items[1]?.text).toBe("/workspace");
	});
	test("never auto-approves and rejects cross-pane responses", async () => {
		const { manager, transport } = fixture();
		const state = await manager.start({ key: "a", cwd: "/workspace" });
		transport.emit("request", {
			id: 1,
			method: "item/commandExecution/requestApproval",
			params: { threadId: state.threadId, command: "echo test" },
		});
		expect(transport.replies).toHaveLength(0);
		expect(state.approvals).toHaveLength(1);
		expect(() => manager.answer("other", "number:1", true)).toThrow();
		manager.answer("a", "number:1", false);
		expect(transport.replies[0]?.result).toEqual({ decision: "decline" });
		expect(state.approvals).toHaveLength(0);
	});
	test("failed sends recover and interrupted turns settle", async () => {
		const { manager, transport } = fixture();
		const state = await manager.start({ key: "a", cwd: "/workspace" });
		transport.failSend = true;
		await expect(
			manager.send({
				key: "a",
				text: "hello",
				model: "gpt-6-astra",
				effort: "low",
				permission: "default",
			}),
		).rejects.toThrow("Model unavailable");
		expect(state.status).toBe("idle");
		transport.failSend = false;
		await manager.send({
			key: "a",
			text: "hello",
			model: "gpt-6-astra",
			effort: "low",
			permission: "default",
		});
		await manager.interrupt("a");
		expect(transport.calls.at(-1)?.params).toEqual({
			threadId: "original-id",
			turnId: "turn-id",
		});
		transport.emit("notification", {
			method: "turn/completed",
			params: { threadId: state.threadId, turn: { status: "interrupted" } },
		});
		expect(state.status).toBe("idle");
		expect(sessionEvents.get("a")?.status).toBe("idle");
		expect(state.error).toBe("Stopped. You can continue below.");
		manager.setLinkedMode("a", "full-access");
		expect(sessionEvents.get("a")?.status).toBe("idle");
		expect(state.permission).toBe("full-access");
	});
	test("out-of-order deltas survive completion and a stopped turn never leaves a running tool", async () => {
		const { manager, transport } = fixture();
		const state = await manager.start({ key: "a", cwd: "/workspace" });
		const notify = (method: string, params: Record<string, unknown>) =>
			transport.emit("notification", {
				method,
				params: { threadId: state.threadId, turnId: "t", ...params },
			});
		notify("turn/started", { turn: { id: "t", startedAt: 100 } });
		notify("item/commandExecution/outputDelta", {
			itemId: "c",
			delta: "first line",
		});
		expect(state.items[0]).toMatchObject({
			text: "first line",
			activityType: "commandExecution",
			status: "inProgress",
		});
		notify("item/completed", {
			item: {
				id: "c",
				type: "commandExecution",
				command: "check",
				exitCode: 0,
				durationMs: 1250,
				aggregatedOutput: null,
			},
		});
		expect(state.items[0]).toMatchObject({
			text: "first line",
			exitCode: 0,
			durationMs: 1250,
			status: "completed",
		});
		notify("item/commandExecution/outputDelta", {
			itemId: "c",
			delta: "duplicate",
		});
		expect(state.items[0].text).toBe("first line");
		notify("item/started", {
			item: { id: "pending", type: "webSearch", query: "docs" },
		});
		notify("turn/completed", {
			turn: {
				id: "t",
				status: "interrupted",
				startedAt: 100,
				completedAt: 110,
				durationMs: 10000,
			},
		});
		expect(state.turns?.[0]).toMatchObject({
			id: "t",
			status: "interrupted",
			startedAt: 100000,
			completedAt: 110000,
			durationMs: 10000,
		});
		expect(state.items[1].status).toBe("interrupted");
		expect(state.items[1].completedAt).toBeNumber();
		expect(state.workingSince).toBeUndefined();
	});
	test("streaming public summary creates an activity even if its start arrives late", async () => {
		const { manager, transport } = fixture();
		const state = await manager.start({ key: "a", cwd: "/workspace" });
		transport.emit("notification", {
			method: "item/reasoning/summaryTextDelta",
			params: {
				threadId: state.threadId,
				turnId: "t",
				itemId: "r",
				delta: "Checking the layout",
			},
		});
		expect(state.items[0]).toMatchObject({
			activityType: "reasoning",
			text: "Checking the layout",
		});
		transport.emit("notification", {
			method: "item/started",
			params: {
				threadId: state.threadId,
				turnId: "t",
				item: { id: "r", type: "reasoning", summary: [] },
			},
		});
		expect(state.items[0].text).toBe("Checking the layout");
		transport.emit("notification", {
			method: "item/reasoning/textDelta",
			params: { threadId: state.threadId, itemId: "r", delta: "private" },
		});
		expect(state.items[0].text).toBe("Checking the layout");
	});
	test("preserves all user text parts and does not expose hook instructions", () => {
		expect(
			normalizeCodexItem(
				{
					type: "userMessage",
					id: "m",
					content: [
						{ type: "text", text: "one" },
						{ type: "text", text: "two" },
					],
				},
				"t",
			)?.text,
		).toBe("one\n\ntwo");
		expect(normalizeCodexItem({ type: "hookPrompt", id: "h" }, "t")).toBeNull();
	});
});

test("Codex completion ignores tools, old turns, duplicate events and interruptions", async () => {
	const { manager, transport } = fixture();
	const state = await manager.start({ key: "notify", cwd: "/workspace" });
	const completions: string[] = [];
	const listener = (notice: { key: string; status: string }) => {
		if (notice.key === "notify" && notice.status === "completed")
			completions.push(notice.key);
	};
	sessionEvents.on("notice", listener);
	try {
		await manager.send({
			key: "notify",
			text: "Work",
			model: "gpt-6-astra",
			effort: "low",
			permission: "default",
		});
		const notify = (method: string, params: Record<string, unknown>) =>
			transport.emit("notification", {
				method,
				params: { threadId: state.threadId, ...params },
			});
		notify("item/completed", {
			item: { id: "tool", type: "commandExecution", exitCode: 0 },
		});
		notify("turn/completed", { turn: { id: "older", status: "completed" } });
		expect(state.status).toBe("working");
		expect(completions).toHaveLength(0);
		notify("turn/completed", { turn: { id: "turn-id", status: "completed" } });
		notify("turn/completed", { turn: { id: "turn-id", status: "completed" } });
		expect(completions).toHaveLength(1);
		await manager.send({
			key: "notify",
			text: "More",
			model: "gpt-6-astra",
			effort: "low",
			permission: "default",
		});
		await manager.interrupt("notify");
		notify("item/started", {
			item: { id: "late-tool", type: "commandExecution" },
		});
		notify("turn/completed", { turn: { id: "turn-id", status: "completed" } });
		expect(completions).toHaveLength(1);
		expect(sessionEvents.get("notify")?.status).toBe("idle");
	} finally {
		sessionEvents.off("notice", listener);
	}
});

test("reattaching an existing pane binds its browser workspace without restarting", async () => {
	const { manager, transport } = fixture();
	await manager.start({ key: "late-workspace", cwd: "/workspace" });
	expect(agentBrowserService.has("codex:late-workspace")).toBe(false);
	await manager.start({
		key: "late-workspace",
		cwd: "/workspace",
		workspaceId: "workspace-a",
	});
	expect(agentBrowserService.has("codex:late-workspace")).toBe(true);
	expect(
		transport.calls.filter((c) => c.method === "thread/start"),
	).toHaveLength(1);
});
test.each([
	true,
	false,
])("MCP tool approvals wait for the user and use the MCP response shape (allow=%s)", async (allow) => {
	const { manager, transport } = fixture();
	await manager.start({
		key: "mcp",
		cwd: "/workspace",
		workspaceId: "workspace-a",
	});
	transport.emit("request", {
		id: "mcp-tool-approval",
		method: "mcpServer/elicitation/request",
		params: {
			threadId: "original-id",
			turnId: "turn-id",
			serverName: "gatedspace_browser",
			mode: "form",
			message: "Allow opening the sidebar preview?",
			requestedSchema: { type: "object", properties: {} },
			_meta: { codex_approval_kind: "mcp_tool_call" },
		},
	});
	expect(transport.replies).toHaveLength(0);
	const card = manager.get("mcp")?.approvals[0];
	expect(card?.detail).toContain("sidebar preview");
	expect(card?.acceptDisabled).toBe(false);
	if (!card) throw new Error("Missing MCP approval");
	await manager.answer("mcp", card.id, allow);
	expect(transport.replies).toEqual([
		{
			id: "mcp-tool-approval",
			result: {
				action: allow ? "accept" : "decline",
				content: allow ? {} : null,
				_meta: null,
			},
		},
	]);
	expect(manager.get("mcp")?.approvals).toHaveLength(0);
});
test("closing a pane cancels an unanswered MCP request without persisting a denial", async () => {
	const { manager, transport } = fixture();
	await manager.start({ key: "mcp-close", cwd: "/workspace" });
	transport.emit("request", {
		id: 7,
		method: "mcpServer/elicitation/request",
		params: {
			threadId: "original-id",
			serverName: "example",
			mode: "form",
			message: "Allow?",
			requestedSchema: { type: "object", properties: {} },
		},
	});
	await manager.close("mcp-close");
	expect(transport.replies).toEqual([
		{ id: 7, result: { action: "cancel", content: null, _meta: null } },
	]);
});
test("MCP forms preserve typed input and unsupported verification cannot be accepted", async () => {
	const { manager, transport } = fixture();
	await manager.start({ key: "mcp-form", cwd: "/workspace" });
	transport.emit("request", {
		id: 8,
		method: "mcpServer/elicitation/request",
		params: {
			threadId: "original-id",
			serverName: "example",
			mode: "form",
			message: "Confirm details",
			requestedSchema: {
				type: "object",
				properties: {
					confirmed: { type: "boolean" },
					count: { type: "integer" },
				},
			},
		},
	});
	const card = manager.get("mcp-form")?.approvals[0];
	if (!card) throw new Error("Missing MCP form");
	expect(() =>
		manager.answer("mcp-form", card.id, true, {
			confirmed: "Yes",
			count: "abc",
		}),
	).toThrow();
	expect(transport.replies).toHaveLength(0);
	await manager.answer("mcp-form", card.id, true, {
		confirmed: "No",
		count: "2",
	});
	expect(transport.replies[0].result).toEqual({
		action: "accept",
		content: { confirmed: false, count: 2 },
		_meta: null,
	});
	transport.emit("request", {
		id: 9,
		method: "mcpServer/elicitation/request",
		params: {
			threadId: "original-id",
			serverName: "example",
			mode: "unknown",
			message: "Verify identity",
		},
	});
	const other = manager.get("mcp-form")?.approvals[0];
	if (!other) throw new Error("Missing verification card");
	expect(other.acceptDisabled).toBe(true);
	expect(() => manager.answer("mcp-form", other.id, true)).toThrow();
	await manager.answer("mcp-form", other.id, false);
	expect(transport.replies[1].result).toEqual({
		action: "decline",
		content: null,
		_meta: null,
	});
});
test("clicking a requested computer Enable notifies the agent without changing permissions", async () => {
	const { manager, transport } = fixture();
	await manager.start({ key: "computer-request", cwd: "/workspace" });
	await manager.notifyComputerEnabled("computer-request");
	const call = transport.calls.find((c) => c.method === "turn/start");
	expect(call?.params.input).toMatchObject([
		{
			type: "text",
			text: expect.stringContaining("I clicked Enable computer control"),
		},
	]);
	expect(call?.params).not.toHaveProperty("approvalPolicy");
	expect(call?.params).not.toHaveProperty("sandboxPolicy");
});

describe("Codex account switching", () => {
	function accountsFixture() {
		class AccountTransport extends FakeTransport {
			resumeFailure = false;
			quotaFailure = false;
			startGate?: Promise<void>;
			async start() {
				await this.startGate;
			}
			async request(method: string, params: unknown = {}) {
				if (this.quotaFailure && method === "turn/start")
					throw new CodexRpcError("Request rejected", -32000, {
						code: "usage_limit_reached",
					});
				if (this.resumeFailure && method === "thread/resume")
					throw new Error("Account unavailable");
				return super.request(method, params);
			}
		}
		const original = new AccountTransport();
		const work = new AccountTransport();
		const bindings = new Map<string, string>();
		let selected = "default";
		const profiles = {
			resolve: (id?: string) => (id && bindings.get(id)) || selected,
			bind: (thread: string, id: string) => {
				bindings.set(thread, id);
			},
			get: (id: string) => {
				if (!["default", "work"].includes(id))
					throw new Error("Unknown account");
				return { id, label: id, home: "/fake" };
			},
		};
		const names = new SessionNameStore({
			load: () => ({ names: {}, aliases: {} }),
			save: () => {},
			legacy: () => null,
			mirror: () => {},
			generate: async () => null,
		});
		const manager = new CodexSessionManager(
			original,
			names,
			profiles,
			() => work,
		);
		managers.push(manager);
		return {
			manager,
			original,
			work,
			bindings,
			select: (id: string) => {
				selected = id;
			},
		};
	}
	test("quota followed by a completed event stays red; Continue preserves settings and conversation", async () => {
		const { manager, original } = accountsFixture();
		const state = await manager.start({
			key: "quota-status",
			cwd: "/workspace",
		});
		await manager.send({
			key: state.key,
			text: "Existing work",
			model: "gpt-6-astra",
			effort: "low",
			permission: "read-only",
			fast: true,
			plan: true,
		});
		const threadId = state.threadId;
		original.emit("notification", {
			method: "error",
			params: {
				threadId,
				error: {
					codexErrorInfo: "usageLimitExceeded",
					message: "Usage limit reached",
				},
				willRetry: false,
			},
		});
		original.emit("notification", {
			method: "turn/completed",
			params: { threadId, turn: { id: "turn", status: "completed" } },
		});
		expect(sessionEvents.get(state.key)).toMatchObject({
			status: "error",
			usageBlocked: true,
		});
		expect(state.usageRecovery?.autoContinue).toBe(false);
		await manager.usageRecovery.continue(state.key);
		const sent = original.calls.filter((c) => c.method === "turn/start");
		expect(sent).toHaveLength(2);
		expect(sent[1]?.params).toMatchObject({
			threadId,
			model: "gpt-6-astra",
			effort: "low",
			serviceTier: "fast",
			sandboxPolicy: { type: "readOnly" },
			collaborationMode: { mode: "plan" },
		});
		expect(state.usageLimit).toBeUndefined();
		expect(sessionEvents.get(state.key)?.usageBlocked).toBe(false);
	});
	test("a quota-rejected send offers recovery without leaving a phantom user message", async () => {
		const { manager, original } = accountsFixture();
		const state = await manager.start({
			key: "quota-rejected-send",
			cwd: "/workspace",
		});
		const history = structuredClone(state.items);
		original.quotaFailure = true;
		await expect(
			manager.send({
				key: state.key,
				text: "Preserve this draft",
				model: "gpt-6-astra",
				effort: "low",
				permission: "read-only",
			}),
		).rejects.toThrow("Request rejected");
		expect(manager.get(state.key)?.usageLimit?.accountId).toBe("default");
		expect(manager.get(state.key)?.items).toEqual(history);
	});
	test("quota recovery resumes the same thread and routes subsequent work to the selected account", async () => {
		const { manager, original, work, bindings } = accountsFixture();
		const state = await manager.start({
			key: "quota-recovery",
			cwd: "/workspace",
		});
		state.permission = "read-only";
		state.status = "working";
		state.turnId = "quota-turn";
		original.emit("notification", {
			method: "turn/completed",
			params: {
				threadId: state.threadId,
				turn: {
					id: "quota-turn",
					status: "failed",
					error: {
						message: "Limit reached",
						codexErrorInfo: "usageLimitExceeded",
					},
				},
			},
		});
		expect(state.usageLimit?.accountId).toBe("default");
		expect(manager.get(state.key)?.status).toBe("idle");
		const incident = state.usageLimit?.id;
		original.emit("notification", {
			method: "error",
			params: {
				threadId: state.threadId,
				error: { message: "You've hit your usage limit" },
				willRetry: false,
			},
		});
		expect(state.usageLimit?.id).toBe(incident);
		const changed = await manager.switchAccount(state.key, "work");
		expect(changed.threadId).toBe(state.threadId);
		expect(changed.permission).toBe("read-only");
		expect(changed.usageLimit).toBeUndefined();
		expect(changed.error).toBeNull();
		expect(bindings.get(state.threadId ?? "")).toBe("work");
		expect(
			work.calls.filter((call) => call.method === "thread/start"),
		).toHaveLength(0);
		await manager.send({
			key: state.key,
			text: "Continue the task",
			model: "gpt-6-astra",
			effort: "low",
			permission: "read-only",
		});
		expect(work.calls.at(-1)?.method).toBe("turn/start");
		expect(original.calls.some((call) => call.method === "turn/start")).toBe(
			false,
		);
	});
	test("a failed account change retains the quota recovery incident and original history", async () => {
		const { manager, original, work } = accountsFixture();
		const state = await manager.start({
			key: "quota-rollback",
			cwd: "/workspace",
		});
		original.emit("notification", {
			method: "error",
			params: {
				threadId: state.threadId,
				error: { codexErrorInfo: "usageLimitExceeded" },
				willRetry: false,
			},
		});
		const incident = state.usageLimit;
		work.resumeFailure = true;
		await expect(manager.switchAccount(state.key, "work")).rejects.toThrow(
			"Account unavailable",
		);
		expect(manager.get(state.key)?.usageLimit).toEqual(incident);
		expect(manager.get(state.key)?.accountId).toBe("default");
		expect(manager.get(state.key)?.items).toBe(state.items);
	});
	test("transient retrying provider errors never offer an account switch", async () => {
		const { manager, original } = accountsFixture();
		const state = await manager.start({
			key: "retry-throttle",
			cwd: "/workspace",
		});
		state.status = "working";
		original.emit("notification", {
			method: "error",
			params: {
				threadId: state.threadId,
				error: { message: "Rate limit exceeded" },
				willRetry: true,
			},
		});
		expect(state.usageLimit).toBeUndefined();
		expect(state.status).toBe("working");
	});
	test("account usage reads never switch the default or an open conversation", async () => {
		const { manager, original, work, bindings } = accountsFixture();
		const state = await manager.start({ key: "usage-only", cwd: "/workspace" });
		const originalCalls = original.calls.length;
		await manager.limitsForAccount("work");
		expect(work.calls.map((call) => call.method)).toEqual([
			"account/rateLimits/read",
		]);
		expect(original.calls).toHaveLength(originalCalls);
		expect(state.accountId).toBe("default");
		expect(bindings.get(state.threadId ?? "")).toBe("default");
	});
	test("resumes the same thread on another account and leaves other sessions connected", async () => {
		const { manager, original, work, bindings } = accountsFixture();
		const first = await manager.start({
			key: "account-one",
			cwd: "/workspace",
			resumeSessionId: "original-id",
			workspaceId: "account-workspace",
		});
		first.permission = "read-only";
		const other = await manager.start({
			key: "account-two",
			cwd: "/workspace",
			resumeSessionId: first.threadId ?? undefined,
			forkSession: true,
		});
		const changed = await manager.switchAccount(first.key, "work");
		expect(changed.threadId).toBe(first.threadId);
		expect(changed.items.map((i) => i.text)).toEqual(
			first.items.map((i) => i.text),
		);
		expect(changed.permission).toBe("read-only");
		expect(changed.workspaceId).toBe("account-workspace");
		expect(
			work.calls.find((c) => c.method === "thread/resume")?.params
				.developerInstructions,
		).toContain("workspace's right sidebar");
		expect(changed.accountId).toBe("work");
		expect(other.accountId).toBe("default");
		expect(bindings.get(changed.threadId ?? "")).toBe("work");
		expect(
			work.calls.some(
				(c) =>
					c.method === "thread/resume" && c.params.threadId === first.threadId,
			),
		).toBe(true);
		await manager.account(first.key);
		expect(work.calls.at(-1)?.method).toBe("account/read");
		await manager.limits("gpt-6-astra", first.key);
		expect(work.calls.at(-1)?.method).toBe("account/rateLimits/read");
		original.emit("notification", {
			method: "turn/started",
			params: { threadId: first.threadId, turn: { id: "stale" } },
		});
		expect(changed.status).toBe("idle");
		work.emit("disconnected", new Error("work offline"));
		expect(changed.status).toBe("error");
		expect(other.status).toBe("idle");
	});
	test("failed resume rolls back without losing the original transcript or binding", async () => {
		const { manager, original, work, bindings } = accountsFixture();
		const first = await manager.start({ key: "rollback", cwd: "/workspace" });
		const items = first.items;
		work.resumeFailure = true;
		await expect(manager.switchAccount(first.key, "work")).rejects.toThrow(
			"Account unavailable",
		);
		expect(manager.get(first.key)?.accountId).toBe("default");
		expect(manager.get(first.key)?.items).toBe(items);
		expect(bindings.get(first.threadId ?? "")).toBe("default");
		expect(original.calls.at(-1)?.method).toBe("thread/resume");
	});
	test("busy and approval-waiting sessions cannot be switched or interrupted implicitly", async () => {
		const { manager, work } = accountsFixture();
		const first = await manager.start({
			key: "busy-account",
			cwd: "/workspace",
		});
		first.status = "working";
		await expect(manager.switchAccount(first.key, "work")).rejects.toThrow(
			"Wait for this turn",
		);
		first.status = "idle";
		first.approvals.push({
			id: "pending",
			method: "approval",
			title: "Approve",
			detail: "",
			questions: [],
		});
		await expect(manager.switchAccount(first.key, "work")).rejects.toThrow(
			"Wait for this turn",
		);
		expect(work.calls).toHaveLength(0);
	});
	test("changing the default never reroutes an already-open conversation", async () => {
		const { manager, original, work, select } = accountsFixture();
		const first = await manager.start({
			key: "pinned-account",
			cwd: "/workspace",
		});
		select("work");
		await manager.send({
			key: first.key,
			text: "Continue",
			model: "gpt-6-astra",
			effort: "low",
			permission: "read-only",
		});
		expect(original.calls.at(-1)?.method).toBe("turn/start");
		expect(work.calls).toHaveLength(0);
	});
	test("closing a pane during a switch waits for it and does not resurrect the session", async () => {
		const { manager, work } = accountsFixture();
		const state = await manager.start({
			key: "closing-account",
			cwd: "/workspace",
		});
		let release!: () => void;
		work.startGate = new Promise<void>((resolve) => {
			release = resolve;
		});
		const switching = manager.switchAccount(state.key, "work");
		const closing = manager.close(state.key);
		expect(manager.get(state.key)?.status).toBe("loading");
		release();
		await switching;
		await closing;
		expect(manager.get(state.key)).toBeUndefined();
		expect(work.calls.at(-1)?.method).toBe("thread/unsubscribe");
	});
	test("identical request IDs remain isolated across account connections", async () => {
		const { manager, original, work } = accountsFixture();
		const first = await manager.start({
			key: "approval-one",
			cwd: "/workspace",
		});
		const other = await manager.start({
			key: "approval-two",
			cwd: "/workspace",
			resumeSessionId: first.threadId ?? undefined,
			forkSession: true,
		});
		const changed = await manager.switchAccount(first.key, "work");
		for (const [connection, state] of [
			[work, changed],
			[original, other],
		] as const)
			connection.emit("request", {
				id: 91,
				method: "item/commandExecution/requestApproval",
				params: { threadId: state.threadId, command: "example" },
			});
		const workId = changed.approvals[0].id;
		expect(workId).not.toBe(other.approvals[0].id);
		expect(() => manager.answer(other.key, workId, true)).toThrow(
			"no longer pending",
		);
		manager.answer(changed.key, workId, false);
		expect(work.replies.at(-1)?.id).toBe(91);
		expect(original.replies).toHaveLength(0);
		original.emit("notification", {
			method: "serverRequest/resolved",
			params: { threadId: other.threadId, requestId: 91 },
		});
		expect(other.approvals).toHaveLength(0);
	});
});
