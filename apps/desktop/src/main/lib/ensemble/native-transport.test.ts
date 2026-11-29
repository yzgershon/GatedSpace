import { beforeEach, expect, mock, test } from "bun:test";
import type { ClaudeStreamEvent } from "../../../shared/claude-session/events";
import type { CodexSessionState } from "../../../shared/codex-session/types";
import type { EnsembleMember } from "../../../shared/ensemble";
import { CodexRpcError } from "../codex-session/rpc-error";
import { UsageRecovery } from "../usage-recovery/usage-recovery";

const member: EnsembleMember = {
	id: "m1",
	key: "pane",
	provider: "codex",
	conversationId: "thread",
	title: "Director",
	role: "Coordinator",
	cwd: "C:/project",
};
const marker = "[Ensemble message test-delivery]";
let state: CodexSessionState;
let events: ClaudeStreamEvent[] = [];
let busy = false;
let activity = "idle";
let sent: unknown;
let resumed: string[] = [];
let rejectSend: Error | undefined;
let rejectResume = false;
const recovery = new UsageRecovery({
	changed: (_key, current) => {
		if (state) state.usageRecovery = current ?? undefined;
	},
	reset: async () => null,
	resume: async (_key, message) => {
		if (rejectResume) {
			rejectResume = false;
			recovery.clear("pane");
			recovery.block("pane", "Later quota window", Date.now() - 1500);
			throw new CodexRpcError("Rejected before start", -32000, {
				code: "usage_limit_reached",
			});
		}
		if (message) resumed.push(message);
	},
});
mock.module("../codex-session/session-manager", () => ({
	codexSessionManager: {
		usageRecovery: recovery,
		get: () => state,
		listSessions: () => [state],
		send: async (input: unknown) => {
			if (rejectSend) {
				recovery.block("pane", "Usage limit", Date.now() - 5000);
				throw rejectSend;
			}
			sent = input;
		},
		interrupt: async () => {},
	},
}));
mock.module("../claude-session/session-manager", () => ({
	claudeSessionManager: {
		usageRecovery: recovery,
		listSessions: () => [{ key: "pane", sessionId: "thread", running: true }],
		getContext: () => ({ cwd: "C:/project" }),
		isBusy: () => busy,
		getBufferedEvents: () => events,
		send: () => {},
		interrupt: () => {},
	},
}));
mock.module("../notifications/session-events", () => ({
	sessionEvents: { get: () => ({ status: activity }) },
}));
mock.module("../session-names", () => ({
	sessionNames: { get: () => "Reviewer" },
}));
const { NativeEnsembleTransport } = await import("./native-transport");
const transport = new NativeEnsembleTransport();
beforeEach(() => {
	recovery.dispose();
	rejectSend = undefined;
	rejectResume = false;
	resumed = [];
	busy = false;
	activity = "idle";
	sent = undefined;
	events = [];
	state = {
		key: "pane",
		threadId: "thread",
		cwd: "C:/project",
		title: "Director",
		model: "current-model",
		effort: "high",
		permission: "read-only",
		status: "idle",
		turnId: null,
		items: [
			{ id: "user", turnId: "turn", kind: "user", title: "", text: marker },
		],
		turns: [{ id: "turn", status: "completed" }],
		approvals: [],
		error: null,
		historyCursor: null,
		diff: "",
		contextTokens: 0,
		contextWindow: 0,
	};
});
test.each([
	"resume",
	"changed history",
	"ambiguous failure",
] as const)("a pre-start refusal preserves the exact unsent handoff for %s", async (mode) => {
	const t = new NativeEnsembleTransport();
	state.items = [
		{
			id: "earlier",
			kind: "user",
			turnId: "earlier",
			title: "",
			text: "An earlier instruction",
		},
	];
	const instruction = `${marker}\nFix the broken pagination and report your checks.`;
	rejectSend =
		mode === "ambiguous failure"
			? new Error("Connection closed")
			: new CodexRpcError("Request rejected", -32000, {
					code: "usage_limit_reached",
				});
	if (mode === "ambiguous failure") {
		await expect(
			t.send(member, instruction, "test-delivery", () => true),
		).rejects.toThrow("Connection closed");
		expect((await t.inspect(member, "test-delivery")).intervened).toBe(true);
		return;
	}
	expect(await t.send(member, instruction, "test-delivery", () => true)).toBe(
		"waiting-reset",
	);
	const stopped = (await t.inspect(member, "test-delivery")).usageLimit;
	if (!stopped) throw new Error("Expected an owned quota incident");
	if (mode === "changed history") {
		state.items.push({
			id: "takeover",
			kind: "user",
			turnId: "newer",
			title: "",
			text: "User continues manually",
		});
		await expect(
			t.continueAfterReset(member, "test-delivery", stopped.id, () => true),
		).rejects.toThrow("changed");
		expect(resumed).toHaveLength(0);
		return;
	}
	rejectSend = undefined;
	rejectResume = true;
	expect(
		await t.continueAfterReset(member, "test-delivery", stopped.id, () => true),
	).toBe("waiting-reset");
	const next = (await t.inspect(member, "test-delivery")).usageLimit;
	if (!next || next.id === stopped.id)
		throw new Error("Expected a new refusal receipt");
	await t.continueAfterReset(member, "test-delivery", next.id, () => true);
	expect(resumed).toEqual([instruction]);
});

test("Codex commentary and working turns never count as an answer", async () => {
	state.items.push({
		id: "commentary",
		turnId: "turn",
		kind: "assistant",
		phase: "commentary",
		title: "",
		text: "Still working",
	});
	state.status = "working";
	expect(
		(await transport.inspect(member, "test-delivery")).response,
	).toBeUndefined();
	state.status = "idle";
	state.items.push({
		id: "final",
		turnId: "turn",
		kind: "assistant",
		phase: "final_answer",
		title: "",
		text: "Final contribution",
	});
	expect(
		(await transport.inspect(member, "test-delivery")).response?.text,
	).toBe("Final contribution");
});
test("interrupted native turns become explicit failures instead of hanging forever", async () => {
	state.turns = [{ id: "turn", status: "interrupted" }];
	state.error = "Stopped";
	expect((await transport.inspect(member, "test-delivery")).response).toEqual({
		text: "Stopped",
		successful: false,
	});
});
test("new user input prevents attributing a later answer to the group", async () => {
	state.items.push({
		id: "new",
		turnId: "next",
		kind: "user",
		title: "",
		text: "An unrelated instruction",
	});
	expect((await transport.inspect(member, "test-delivery")).intervened).toBe(
		true,
	);
});
test("native sends preserve model, effort, and restricted permissions", async () => {
	await transport.send(member, marker, "test-delivery");
	expect(sent).toMatchObject({
		model: "current-model",
		effort: "high",
		permission: "read-only",
	});
	state.approvals = [
		{
			id: "question",
			method: "requestUserInput",
			title: "Question",
			detail: "",
			questions: [],
		},
	];
	await expect(transport.send(member, marker, "test-delivery")).rejects.toThrow(
		"busy",
	);
});
test("Claude waits for its terminal result and ignores child-agent text", async () => {
	// Minimal native protocol fixtures; only a terminal result is an acknowledgment.
	events = [
		{
			type: "local_user_message",
			id: "user",
			text: marker,
			timestamp: Date.now(),
		} as ClaudeStreamEvent,
		{
			type: "assistant",
			parent_tool_use_id: "child",
			message: { content: [{ type: "text", text: "Unrelated child output" }] },
		} as ClaudeStreamEvent,
		{
			type: "assistant",
			parent_tool_use_id: null,
			message: { content: [{ type: "text", text: "Reviewed result" }] },
		} as ClaudeStreamEvent,
	];
	const reviewer = { ...member, provider: "claude" as const };
	expect(
		(await transport.inspect(reviewer, "test-delivery")).response,
	).toBeUndefined();
	events.push({
		type: "result",
		result: "Reviewed result",
		is_error: false,
	} as ClaudeStreamEvent);
	busy = true;
	expect(
		(await transport.inspect(reviewer, "test-delivery")).response,
	).toBeUndefined();
	busy = false;
	expect((await transport.inspect(reviewer, "test-delivery")).response).toEqual(
		{ text: "Reviewed result", successful: true },
	);
});

test.each([
	"claude",
	"codex",
] as const)("%s continues only its own quota-stopped delivery and correlates the new turn", async (provider) => {
	const owner = { ...member, provider };
	const incident = recovery.block(
		"pane",
		"Usage limit reached",
		Date.now() - 5000,
	);
	events = [
		{ type: "local_user_message", id: "original", text: marker, at: 0 },
	];
	state.status = "error";
	activity = "error";
	expect((await transport.inspect(owner, "test-delivery")).usageLimit?.id).toBe(
		incident.id,
	);
	await expect(
		transport.continueAfterReset(owner, "test-delivery", "stale", () => true),
	).rejects.toThrow("changed");
	await expect(
		transport.continueAfterReset(
			{ ...owner, conversationId: "other" },
			"test-delivery",
			incident.id,
			() => true,
		),
	).rejects.toThrow("changed");
	await transport.continueAfterReset(
		owner,
		"test-delivery",
		incident.id,
		() => true,
	);
	expect(resumed).toHaveLength(1);
	expect(resumed[0].startsWith(marker)).toBe(true);
	state.status = "idle";
	activity = "idle";
	state.items.push(
		{
			kind: "user",
			id: "resume",
			text: resumed[0],
			turnId: "after",
			title: "",
		},
		{
			kind: "assistant",
			id: "reply",
			text: "Verified fix",
			turnId: "after",
			phase: "final_answer",
			title: "",
		},
	);
	state.turns?.push({ id: "after", status: "completed" });
	events.push(
		{ type: "local_user_message", id: "resume", text: resumed[0], at: 2 },
		{
			type: "result",
			result: "Verified fix",
			is_error: false,
		} as ClaudeStreamEvent,
	);
	expect((await transport.inspect(owner, "test-delivery")).response?.text).toBe(
		"Verified fix",
	);
	recovery.block("pane", "Second incident", Date.now() - 3000);
	events.push({
		type: "local_user_message",
		id: "manual",
		text: "User takeover",
		at: 5,
	});
	state.items.push({
		kind: "user",
		id: "manual",
		text: "User takeover",
		turnId: "human",
		title: "",
	});
	expect((await transport.inspect(owner, "test-delivery")).intervened).toBe(
		true,
	);
	expect(
		(await transport.inspect(owner, "test-delivery")).usageLimit,
	).toBeUndefined();
});
