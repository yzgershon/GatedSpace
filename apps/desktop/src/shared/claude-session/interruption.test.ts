import { expect, test } from "bun:test";
import type { ClaudeStreamEvent } from "./events";
import { applyEvent, buildTimeline, settled } from "./timeline";

const event = (value: unknown) => value as ClaudeStreamEvent;
const prompt = event({
	type: "local_user_message",
	id: "prompt",
	text: "Check the change",
	at: 42,
});
const marker = event({
	type: "user",
	uuid: "stop",
	parent_tool_use_id: null,
	timestamp: "2026-11-29T04:05:12.655Z",
	message: {
		role: "user",
		content: [{ type: "text", text: "[Request interrupted by user]" }],
	},
});
const receipt = {
	type: "result",
	uuid: "result",
	subtype: "error_during_execution",
	is_error: true,
	result: "",
	errors: ["The stream ended"],
	terminal_reason: "aborted_streaming",
	stop_reason: "tool_use",
	duration_ms: 11428,
	num_turns: 3,
	total_cost_usd: 28.962,
	timestamp: "2026-11-29T04:05:12.659Z",
};

test("the live interruption and its saved marker represent one neutral stop", () => {
	const live = buildTimeline([prompt, marker, event(receipt)]);
	const restored = settled(buildTimeline([prompt, marker]));
	expect(live.status).toBe("idle");
	expect(live.workingSince).toBeUndefined();
	expect(live.items.map((i) => i.kind)).toEqual(["user", "notice"]);
	expect(live.turnRecovery).toEqual({
		kind: "interrupted",
		itemId: "stop",
		at: Date.parse("2026-11-29T04:05:12.655Z"),
	});
	expect(restored.turnRecovery).toEqual(live.turnRecovery);
	expect(live.costUsd).toBe(28.962);
	expect(buildTimeline([prompt, event(receipt)]).turnRecovery?.kind).toBe(
		"interrupted",
	);
	expect(applyEvent(live, prompt).turnRecovery).toBeUndefined();
});

test("real prompt text and tool results quoting the stop marker stay intact", () => {
	const literal = event({
		type: "local_user_message",
		id: "user",
		text: "[Request interrupted by user]",
	});
	const quote = event({
		type: "user",
		uuid: "quote",
		message: {
			content: [
				{ type: "text", text: "Explain [Request interrupted by user]" },
			],
		},
	});
	const nested = event({ ...marker, parent_tool_use_id: "subagent" });
	for (const entry of [literal, quote, nested]) {
		const value = buildTimeline([entry]);
		expect(value.turnRecovery).toBeUndefined();
		expect(value.items[0]?.kind).toBe("user");
	}
	const tool = event({
		type: "user",
		message: {
			content: [
				{
					type: "tool_result",
					tool_use_id: "tool",
					content: "[Request interrupted by user]",
				},
			],
		},
	});
	expect(buildTimeline([tool]).turnRecovery).toBeUndefined();
});

test("an unfinished tool stops pulsing without being counted as successful", () => {
	const tool = event({
		type: "assistant",
		uuid: "call",
		parent_tool_use_id: null,
		message: {
			content: [
				{ type: "tool_use", id: "a", name: "Read", input: {} },
				{ type: "tool_use", id: "b", name: "Read", input: {} },
			],
		},
	});
	const finished = event({
		type: "user",
		uuid: "output",
		message: {
			content: [{ type: "tool_result", tool_use_id: "a", content: "read" }],
		},
	});
	const timeline = buildTimeline([
		prompt,
		tool,
		finished,
		marker,
		event(receipt),
	]);
	expect(
		timeline.items.filter((i) => i.kind === "tool").map((t) => t.status),
	).toEqual(["success", "interrupted"]);
});

test("provider errors, sign-in failures, installation failures and a child result stay distinct", () => {
	const failure = event({
		...receipt,
		terminal_reason: "failed",
		errors: ["Service unavailable"],
	});
	const failed = buildTimeline([prompt, failure]);
	expect(failed.status).toBe("error");
	expect(failed.turnRecovery?.kind).toBe("failed");
	expect(failed.turnRecovery?.detail).toBe("Service unavailable");
	expect(
		buildTimeline([prompt, event({ ...failure, api_error_status: 401 })])
			.turnRecovery?.kind,
	).toBe("sign-in");
	expect(
		buildTimeline([
			event({
				type: "local_notice",
				id: "install",
				text: "missing",
				fatal: true,
				cause: "missing-cli",
			}),
		]).turnRecovery?.kind,
	).toBe("install");
	expect(
		buildTimeline([
			event({ type: "local_notice", id: "crash", text: "exit 1", fatal: true }),
		]).turnRecovery?.kind,
	).toBe("disconnected");
	expect(
		buildTimeline([prompt, event({ ...failure, parent_tool_use_id: "child" })])
			.status,
	).toBe("streaming");
});

test("a process exit after an authentication failure keeps the sign-in action and diagnostics", () => {
	const timeline = buildTimeline([
		prompt,
		event({
			...receipt,
			terminal_reason: "failed",
			api_error_status: 401,
			errors: ["Sign-in expired"],
		}),
		event({
			type: "local_notice",
			id: "exit",
			text: "Claude exited with code 1.",
			fatal: true,
			cause: "process-exit",
		}),
	]);
	expect(timeline.turnRecovery?.kind).toBe("sign-in");
	expect(timeline.turnRecovery?.detail).toContain("Sign-in expired");
	expect(timeline.turnRecovery?.detail).toContain("Claude exited with code 1.");
	expect(timeline.items.map((item) => item.kind)).toEqual(["user", "result"]);
});

test("a stop marker or late provider frame cannot clear the real usage limit", () => {
	const quota = event({
		type: "local_usage_recovery",
		recovery: {
			id: "quota",
			resetAt: null,
			autoContinue: false,
			continuing: false,
			message: "Usage limit reached",
		},
	});
	const assistant = event({
		type: "assistant",
		uuid: "warning",
		parent_tool_use_id: null,
		message: {
			model: "<synthetic>",
			content: [{ type: "text", text: "You've hit your limit" }],
		},
	});
	const after = buildTimeline([
		prompt,
		quota,
		marker,
		assistant,
		event(receipt),
		event({
			type: "local_notice",
			id: "exit",
			text: "Claude exited with code 1.",
			fatal: true,
			cause: "process-exit",
		}),
	]);
	expect(after.status).toBe("error");
	expect(after.turnRecovery).toBeUndefined();
	expect(after.items.some((item) => item.id === "exit")).toBe(false);
	expect(after.usageRecovery?.id).toBe("quota");
	expect(after.items.some((i) => i.kind === "notice" && i.interrupted)).toBe(
		false,
	);
});
