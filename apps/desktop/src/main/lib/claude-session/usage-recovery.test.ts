import { afterAll, afterEach, expect, mock, spyOn, test } from "bun:test";
import { EventEmitter } from "node:events";
import {
	type ClaudeStreamEvent,
	parseLiveStreamLine,
} from "../../../shared/claude-session/events";
import {
	applyEvent,
	buildTimeline,
} from "../../../shared/claude-session/timeline";
import { USAGE_CONTINUE_MESSAGE } from "../../../shared/usage-recovery";
import type { ClaudeSessionOptions, ClaudeSessionTransport } from "./transport";
import * as usageRefresh from "./usage-refresh";

// No real CLI, credentials, transcripts, names, or cross-process locks are touched.
let canResume = true;
let heldElsewhere = false;
mock.module("./transcript", () => ({
	canResumeUnderConfigDir: () => canResume,
}));
const refresh = spyOn(usageRefresh, "refreshProfileUsage").mockResolvedValue(
	null,
);
const quotaReset = spyOn(usageRefresh, "readProfileQuotaReset").mockReturnValue(
	null,
);
afterAll(() => {
	refresh.mockRestore();
	quotaReset.mockRestore();
});
mock.module("./cost-store", () => ({
	getSessionCost: () => 0,
	recordSessionCost: () => {},
}));
mock.module("../session-names", () => ({
	sessionNames: { open: () => {}, bind: () => {}, firstPrompt: () => {} },
	sessionNamingInstructions: () => "",
}));
mock.module("@superset/shared/session-lock", () => ({
	acquireSessionLock: () => ({ ok: !heldElsewhere }),
	listHeldSessionIds: () => [],
	releaseSessionLock: () => {},
}));
const { ClaudeSessionManager } = await import("./session-manager");
const { sessionEvents } = await import("../notifications/session-events");

class Transport extends EventEmitter {
	sent: string[] = [];
	isRunning = false;
	autoInit = true;
	reportsSignedOut = false;
	constructor(readonly options: ClaudeSessionOptions) {
		super();
	}
	start() {
		this.isRunning = true;
		if (this.autoInit) this.ready();
	}
	ready() {
		this.emit("event", {
			type: "system",
			subtype: "init",
			session_id: "saved-conversation",
			model: this.options.model,
		} as ClaudeStreamEvent);
	}
	sendUserMessage(text: string) {
		this.sent.push(text);
	}
	dispose() {
		this.isRunning = false;
	}
	interrupt() {}
	result() {
		this.emit("event", {
			type: "result",
			subtype: "success",
			is_error: false,
			result: "Usage limit",
			uuid: "result",
			session_id: "saved-conversation",
		});
	}
	quota() {
		this.emit("event", {
			type: "rate_limit_event",
			rate_limit_info: {
				status: "rejected",
				resetsAt: Date.now() / 1000 + 3600,
			},
		});
		this.result();
	}
}

const managers: InstanceType<typeof ClaudeSessionManager>[] = [];
function fixture(deferRestart = false) {
	const transports: Transport[] = [];
	const manager = new ClaudeSessionManager((options) => {
		const transport = new Transport(options);
		transport.autoInit = !(deferRestart && transports.length);
		transports.push(transport);
		return transport as unknown as ClaudeSessionTransport;
	});
	managers.push(manager);
	manager.start("pane", {
		cwd: "/fixture",
		configDir: "/fixture/account",
		model: "chosen-model",
		permissionMode: "manual",
		fast: true,
	});
	return { manager, transports, transport: transports[0] as Transport };
}
afterEach(() => {
	for (const manager of managers.splice(0)) manager.disposeAll();
	canResume = true;
	heldElsewhere = false;
});

test("only confirmed model changes reach linked panes and their replays", async () => {
	const { manager, transport } = fixture();
	const changes: string[] = [];
	manager.on("event:pane", (e) => {
		if (e.type === "local_model") changes.push(e.model);
	});
	for (const reply of ["Unknown model", "Set model to Sonnet 5.6"]) {
		const pending = manager.runCommand("pane", "/model sonnet");
		transport.emit("event", {
			type: "result",
			subtype: "success",
			is_error: false,
			result: reply,
			num_turns: 0,
		});
		expect(await pending).toBe(reply);
	}
	expect(changes).toEqual(["sonnet"]);
	expect(
		manager.getBufferedEvents("pane").filter((e) => e.type === "local_model"),
	).toEqual([{ type: "local_model", model: "sonnet" }]);
});

test("linked Claude permission changes reuse the conversation and account, without sending a prompt", () => {
	const { manager, transport, transports } = fixture();
	const events: string[] = [];
	manager.on("mode:pane", (e) => events.push(e.mode));
	manager.setLinkedMode("pane", "plan");
	expect(manager.getSessionMode("pane")).toBe("plan");
	expect(transport.isRunning).toBe(false);
	expect(transports[1]?.options).toMatchObject({
		...transport.options,
		resumeSessionId: "saved-conversation",
		forkSession: false,
		permissionMode: "plan",
	});
	manager.setLinkedMode("pane", "bypassPermissions");
	manager.setLinkedMode("pane", "manual");
	expect(events).toEqual(["plan", "bypassPermissions", "manual"]);
	expect(transports.flatMap((t) => t.sent)).toEqual([]);
	expect(
		manager
			.getBufferedEvents("pane")
			.some((e) => String(e.type) === "linked_mode"),
	).toBe(false);
});

test("a brand new Claude pane can switch modes before its transcript exists", () => {
	const { manager, transports } = fixture();
	canResume = false;
	manager.setLinkedMode("pane", "plan");
	expect(transports).toHaveLength(2);
	expect(transports[1]?.options.resumeSessionId).toBeUndefined();
	expect(transports[1]?.options.permissionMode).toBe("plan");
	expect(transports.flatMap((t) => t.sent)).toEqual([]);
});

test("a linked mode change cannot fork, replace a busy Claude or move accounts", () => {
	const { manager, transport, transports } = fixture();
	manager.send("pane", "Keep this conversation");
	transport.result();
	canResume = false;
	expect(() => manager.setLinkedMode("pane", "bypassPermissions")).toThrow();
	canResume = true;
	heldElsewhere = true;
	expect(() => manager.setLinkedMode("pane", "plan")).toThrow();
	heldElsewhere = false;
	expect(transport.isRunning).toBe(true);
	manager.send("pane", "Keep working");
	expect(() => manager.setLinkedMode("pane", "bypassPermissions")).toThrow();
	expect(transports).toHaveLength(1);
	expect(manager.getSessionMode("pane")).toBe("manual");
});

test("continuing an interrupted turn reuses its live transport and sends one request", async () => {
	const { manager, transport, transports } = fixture();
	manager.send("pane", "Check the change");
	manager.interrupt("pane");
	transport.emit("event", {
		type: "result",
		uuid: "stop",
		is_error: true,
		terminal_reason: "aborted_streaming",
		result: "",
	});
	await manager.continueStoppedTurn("pane");
	await expect(manager.continueStoppedTurn("pane")).rejects.toThrow(
		"current turn",
	);
	expect(transports).toHaveLength(1);
	expect(transport.sent).toHaveLength(2);
	expect(transport.sent[1]).toStartWith("Continue from where you stopped.");
	expect(manager.usageRecovery.get("pane")).toBeNull();
});

test("a manual continuation reconnects to the saved id and respects a newer user message", async () => {
	const { manager, transport, transports } = fixture(true);
	transport.isRunning = false;
	transport.emit("exit", { code: 1, signal: null });
	const pending = manager.continueStoppedTurn("pane");
	await expect(manager.continueStoppedTurn("pane")).rejects.toThrow(
		"already reconnecting",
	);
	const next = transports[1];
	if (!next) throw new Error("Expected a reconnected transport");
	expect(next.options.resumeSessionId).toBe("saved-conversation");
	expect(next.options.configDir).toBe(transport.options.configDir);
	expect(next.options.forkSession).toBe(false);
	manager.send("pane", "My new direction");
	next.ready();
	await expect(pending).rejects.toThrow("canceled");
	expect(next.sent).toEqual(["My new direction"]);
});

test("a real quota stop keeps its own manual and automatic controls", async () => {
	const { manager, transport } = fixture();
	transport.quota();
	await expect(manager.continueStoppedTurn("pane")).rejects.toThrow(
		"usage limit controls",
	);
	expect(manager.usageRecovery.get("pane")).toBeTruthy();
	expect(transport.sent).toHaveLength(0);
});

test("restoring effort never appears as a reply, replay entry or completed prompt", () => {
	const { manager, transport } = fixture();
	manager.send("pane", "/effort xhigh", true);
	manager.send("pane", "/effort xhigh", true);
	manager.send("pane", "My actual request");
	const before = manager.getBufferedEvents("pane").length;
	transport.emit("event", {
		type: "result",
		subtype: "success",
		is_error: false,
		num_turns: 0,
		result: "Set effort level to xhigh",
	});
	expect(manager.getBufferedEvents("pane")).toHaveLength(before);
	expect(sessionEvents.get("pane")?.status).toBe("working");
	expect(transport.sent).toEqual(["/effort xhigh", "My actual request"]);
	transport.result();
	expect(manager.getBufferedEvents("pane")).toHaveLength(before + 1);
});

test("a queued effort confirmation after Claude's final answer leaves the pane idle", () => {
	const { manager, transport } = fixture();
	manager.send("pane", "Check the version");
	manager.send("pane", "/effort xhigh", true);
	const answer = {
		type: "result",
		subtype: "success",
		is_error: false,
		num_turns: 5,
		result: "GatedSpace 1.18.70",
	};
	transport.emit("event", answer);
	const before = [...manager.getBufferedEvents("pane")];
	const text =
		"Set effort level to xhigh (this session only): Deeper reasoning than high, just below maximum (on supported models)";
	transport.emit("event", {
		type: "assistant",
		message: { model: "<synthetic>", content: [{ type: "text", text }] },
	});
	transport.emit("event", { ...answer, result: text, num_turns: 0 });
	expect(
		before.filter((e) => e.type === "result").map((e) => e.result),
	).toEqual([answer.result]);
	expect(manager.getBufferedEvents("pane")).toEqual(before);
	expect(manager.isBusy("pane")).toBe(false);
});

test("Claude quota is red, replayable and continues the same live conversation once", async () => {
	const { manager, transport } = fixture();
	manager.send("pane", "Existing request");
	transport.quota();
	expect(sessionEvents.get("pane")).toMatchObject({
		status: "error",
		usageBlocked: true,
	});
	expect(
		manager
			.getBufferedEvents("pane")
			.some((e) => e.type === "local_usage_recovery" && e.recovery),
	).toBe(true);
	await manager.usageRecovery.continue("pane");
	expect(transport.sent).toEqual(["Existing request", USAGE_CONTINUE_MESSAGE]);
	expect(manager.usageRecovery.get("pane")).toBeNull();
	expect(sessionEvents.get("pane")?.status).toBe("working");
});

test("a speed change only consumes its local acknowledgement and keeps a concurrent real reply", async () => {
	const { manager, transport, transports } = fixture();
	manager.send("pane", "/effort xhigh", true);
	const pending = manager.runCommand("pane", "/fast on");
	const reply = (result: string, num_turns: number) => ({
		type: "result",
		num_turns,
		result,
		is_error: false,
	});
	transport.emit("event", reply("Set effort level to xhigh", 0));
	transport.emit("event", reply("We discussed fast mode.", 1));
	transport.emit(
		"event",
		reply(
			"Fast mode unavailable: Fast mode has been disabled by your organization",
			0,
		),
	);
	expect(await pending).toContain("disabled by your organization");
	const results = manager
		.getBufferedEvents("pane")
		.filter((e) => e.type === "result");
	expect(results.map((e) => e.result)).toEqual(["We discussed fast mode."]);
	const off = manager.runCommand("pane", "/fast off");
	transport.emit("event", reply("Fast mode OFF (this session only)", 0));
	expect(await off).toContain("OFF");
	transport.quota();
	transport.isRunning = false;
	transport.emit("exit", { code: 0, signal: null });
	await manager.usageRecovery.continue("pane");
	expect(transports[1]?.options.fast).toBe(false);
});

test("a signed-out Claude pane gets a sign-in explanation when the CLI returns its generic organization error", async () => {
	const { manager, transport } = fixture();
	transport.reportsSignedOut = true;
	const reply = manager.runCommand("pane", "/fast on");
	transport.emit("event", {
		type: "result",
		num_turns: 0,
		is_error: false,
		result:
			"Fast mode unavailable: Fast mode has been disabled by your organization",
	});
	expect(await reply).toContain("Sign in to Claude for this pane");
});

test("a disconnected Claude continues its saved ID and retains account, effort, speed and permissions", async () => {
	const { manager, transport, transports } = fixture();
	manager.send("pane", "/effort max", true);
	manager.send("pane", "Existing request");
	transport.quota();
	transport.isRunning = false;
	transport.emit("exit", { code: 0, signal: null });
	await manager.usageRecovery.continue("pane");
	expect(transports).toHaveLength(2);
	expect(transports[1]?.options).toMatchObject({
		resumeSessionId: "saved-conversation",
		configDir: "/fixture/account",
		permissionMode: "manual",
		model: "chosen-model",
		fast: true,
		forkSession: false,
	});
	expect(transports[1]?.sent).toEqual(["/effort max", USAGE_CONTINUE_MESSAGE]);
});

test.each([
	"missing transcript",
	"another writer",
])("continuation refuses %s instead of silently creating a fork or new chat", async (reason) => {
	const { manager, transport, transports } = fixture();
	transport.quota();
	transport.isRunning = false;
	transport.emit("exit", { code: 0, signal: null });
	canResume = reason !== "missing transcript";
	heldElsewhere = reason === "another writer";
	await expect(manager.usageRecovery.continue("pane")).rejects.toThrow();
	expect(transports).toHaveLength(1);
	expect(transport.sent).toHaveLength(0);
	expect(manager.usageRecovery.get("pane")?.autoContinue).toBe(false);
});

test("an unresolved question is not answered or dismissed by continuation", async () => {
	const { manager, transport } = fixture();
	transport.quota();
	transport.emit("event", {
		type: "local_permissions",
		requests: [{ id: "q", tool: "AskUserQuestion", input: {} }],
	});
	await expect(manager.usageRecovery.continue("pane")).rejects.toThrow(
		"pending question",
	);
	expect(transport.sent).toHaveLength(0);
});

test("a manual message during reconnection cancels the automatic continuation", async () => {
	const { manager, transport, transports } = fixture(true);
	transport.quota();
	transport.isRunning = false;
	transport.emit("exit", { code: 0, signal: null });
	const continuation = manager.usageRecovery.continue("pane");
	manager.send("pane", "New direction from the user");
	transports[1]?.ready();
	await expect(continuation).rejects.toThrow("canceled");
	expect(transports[1]?.sent).toEqual(["New direction from the user"]);
	expect(manager.usageRecovery.get("pane")).toBeNull();
});

test("reattaching to two live Claude panes preserves each turn's clock through steering and a fresh turn", () => {
	const { manager, transport } = fixture();
	manager.start("other", { cwd: "/fixture/other" });
	using clock = spyOn(Date, "now").mockReturnValue(10_000);
	const replay = (key: string) => buildTimeline(manager.getBufferedEvents(key));
	manager.send("pane", "First request");
	clock.mockReturnValue(27_000);
	manager.send("other", "Second request");
	clock.mockReturnValue(50_000);
	manager.send("pane", "Check one more thing");
	expect(replay("pane").workingSince).toBe(10_000);
	expect(replay("other").workingSince).toBe(27_000);
	expect(manager.getBufferedEvents("pane").at(-1)).toMatchObject({
		type: "local_user_message",
		at: 50_000,
		turnStartedAt: 10_000,
	});
	transport.result();
	expect(replay("pane").workingSince).toBeUndefined();
	clock.mockReturnValue(60_000);
	manager.send("pane", "New turn");
	expect(replay("pane").workingSince).toBe(60_000);
	expect(replay("other").workingSince).toBe(27_000);
});

test("compaction survives switching panes and the CLI handoff never becomes a prompt", () => {
	const { manager, transport } = fixture();
	using clock = spyOn(Date, "now").mockReturnValue(10_000);
	let live = buildTimeline(manager.getBufferedEvents("pane"));
	const delivered: string[] = [];
	manager.on("event:pane", (event: ClaudeStreamEvent) => {
		if (event.type === "user") delivered.push(event.uuid);
		live = applyEvent(live, event);
	});
	const emit = (event: object) =>
		transport.emit("event", parseLiveStreamLine(JSON.stringify(event), 20_000));
	const replay = () => buildTimeline(manager.getBufferedEvents("pane"));
	const summary =
		"This session is being continued from a previous conversation that ran out of context.";
	manager.send("pane", "Keep the original request");
	clock.mockReturnValue(20_000);
	emit({ type: "system", subtype: "status", status: "compacting" });
	emit({
		type: "system",
		subtype: "status",
		status: null,
		permissionMode: "default",
	});
	emit({ type: "system", subtype: "status", status: "requesting" });
	expect(live.compacting).toBe(true);
	expect(replay()).toMatchObject({ compacting: true, workingSince: 10_000 });

	emit({
		type: "system",
		subtype: "status",
		status: null,
		compact_result: "success",
	});
	const boundary = {
		type: "system",
		subtype: "compact_boundary",
		uuid: "boundary",
		compact_metadata: { trigger: "manual", pre_tokens: 22000 },
	};
	emit(boundary);
	emit({
		type: "user",
		uuid: "handoff",
		isReplay: true,
		isSynthetic: true,
		message: { role: "user", content: summary },
	});
	emit(boundary);
	expect(live.compacting).toBeFalsy();
	expect(live.items.map((item) => item.kind)).toEqual(["user", "compaction"]);
	expect(live.items.at(-1)).toMatchObject({ id: "boundary", at: 20_000 });
	expect(replay()).toEqual(live);
	expect(manager.getBufferedEvents("pane")).not.toContainEqual(
		expect.objectContaining({ uuid: "handoff" }),
	);
	// Someone can quote the exact same text. Even a replayed real prompt is theirs.
	emit({
		type: "user",
		uuid: "genuine",
		isReplay: true,
		message: { content: summary },
	});
	expect(live.items.at(-1)).toMatchObject({ kind: "user", text: summary });
	emit({
		type: "user",
		uuid: "stopped",
		isSynthetic: true,
		message: {
			content: [{ type: "text", text: "[Request interrupted by user]" }],
		},
	});
	expect(delivered).toEqual(["genuine", "stopped"]);
	expect(live.turnRecovery?.kind).toBe("interrupted");
	expect(replay().turnRecovery?.kind).toBe("interrupted");
});

test("a replay retains independent thought durations without buffering token deltas", () => {
	const { manager, transport } = fixture();
	using clock = spyOn(Date, "now").mockReturnValue(4_000);
	const stream = (at: number, parent: string | null, event: object) => {
		clock.mockReturnValue(at);
		transport.emit(
			"event",
			parseLiveStreamLine(
				JSON.stringify({
					type: "stream_event",
					parent_tool_use_id: parent,
					event,
				}),
				at,
			),
		);
	};
	const start = {
		type: "content_block_start",
		index: 0,
		content_block: { type: "thinking", thinking: "" },
	};
	const stop = { type: "content_block_stop", index: 0 };
	stream(4_000, null, { type: "message_start", message: {} });
	stream(5_000, null, start);
	stream(7_000, "worker", start);
	stream(8_000, "worker", {
		type: "content_block_delta",
		index: 0,
		delta: { type: "thinking_delta", thinking: "Partial" },
	});
	stream(11_000, "worker", stop);
	stream(17_000, null, stop);
	for (const parent of ["worker", null]) {
		transport.emit("event", {
			type: "assistant",
			uuid: parent ?? "root",
			parent_tool_use_id: parent,
			timestamp: new Date(20_000).toISOString(),
			message: { content: [{ type: "thinking", thinking: "Final" }] },
		});
	}
	const events = manager.getBufferedEvents("pane");
	expect(
		events.some(
			(e) =>
				e.type === "stream_event" && e.event.type === "content_block_delta",
		),
	).toBe(false);
	const restored = buildTimeline(events);
	expect(restored.workingSince).toBe(4_000);
	expect(restored.items.filter((i) => i.kind === "thinking")).toMatchObject([
		{
			parentToolUseId: null,
			startedAt: 5_000,
			finishedAt: 17_000,
			text: "Final",
		},
		{
			parentToolUseId: "worker",
			startedAt: 7_000,
			finishedAt: 11_000,
			text: "Final",
		},
	]);
});
