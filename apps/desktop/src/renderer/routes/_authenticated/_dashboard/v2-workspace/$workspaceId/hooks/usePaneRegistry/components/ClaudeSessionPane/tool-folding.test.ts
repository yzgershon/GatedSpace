/**
 * Tests for folding a run of bodyless tool calls.
 *
 * In their own file because `SessionTimelineView.tsx` cannot be imported from a
 * test: it reaches the electron tRPC client through the skin tokens, and that
 * has no global outside a renderer. The logic lives in `tool-folding.ts` for
 * exactly that reason.
 */
import { describe, expect, test } from "bun:test";
import {
	activityGroupLabel,
	groupTranscriptActivity,
} from "renderer/components/SessionConversation/activity-groups";
import type { ClaudeStreamEvent } from "shared/claude-session/events";
import type { ToolItem } from "shared/claude-session/timeline";
import { buildTimeline } from "shared/claude-session/timeline";
import {
	claudeActivityType,
	conversationItems,
	foldRuns,
	foldSummary,
	itemsWithRecoveryCard,
} from "./tool-folding";

function tool(
	name: string,
	input: Record<string, unknown>,
	extra: Partial<ToolItem> = {},
): ToolItem {
	return {
		kind: "tool",
		id: `tool-${name}`,
		toolUseId: `use-${name}`,
		name,
		input,
		status: "success",
		parentToolUseId: null,
		...extra,
	};
}

/** A distinct id per call, so a run of the same tool is a run of real items. */
function call(
	name: string,
	n: number,
	extra: Partial<ToolItem> = {},
): ToolItem {
	return {
		...tool(name, {}, extra),
		id: `${name}-${n}`,
		toolUseId: `u-${name}-${n}`,
	};
}

test("Conversation retains tool details and real replies without duplicate turn receipts", () => {
	const tools = [
		call("Read", 1),
		call("Bash", 2, { status: "error" }),
		call("Edit", 3, { status: "running" }),
	];
	const text = {
		kind: "text",
		id: "final",
		text: "Done with the change",
		parentToolUseId: null,
	} as const;
	const result = {
		kind: "result",
		id: "r",
		result: text.text,
		isError: false,
		numTurns: 1,
		durationMs: 11000,
		costUsd: 0,
	} as const;
	expect(conversationItems([...tools, text, result])).toEqual([...tools, text]);
	expect(conversationItems([result])).toEqual([{ ...text, id: "r" }]);
	const update = { ...text, id: "update", text: "Checking the file." };
	expect(conversationItems([update, tools[0], { ...result, at: 20 }])).toEqual([
		update,
		tools[0],
		{ ...text, id: "r", at: 20 },
	]);
	expect(
		conversationItems([
			update,
			text,
			{ ...result, result: `${update.text}\n\n${text.text}` },
		]),
	).toEqual([update, text]);
	expect(conversationItems([{ ...result, result: "" }])).toEqual([]);
	expect(conversationItems([{ ...result, isError: true }])).toEqual([
		{ ...result, isError: true },
	]);
});

test("streaming activity keeps one disclosure as reasoning is finalized and tools arrive", () => {
	const draft = {
		kind: "thinking",
		id: "draft",
		text: "Checking the layout",
		parentToolUseId: null,
	} as const;
	const finished = { ...draft, id: "final" };
	const tools = [call("ToolSearch", 1), call("Agent", 2), call("Bash", 3)];
	const live = groupTranscriptActivity([draft], claudeActivityType)[0];
	const replay = groupTranscriptActivity(
		conversationItems([finished, { ...draft, text: " " }, ...tools]),
		claudeActivityType,
	);
	expect(replay).toHaveLength(1);
	const group = replay[0];
	if (live.kind !== "activity" || group.kind !== "activity")
		throw new Error("Expected a single activity group");
	expect(group.key).toBe(live.key);
	expect(group.items).toEqual([finished, ...tools]);
	expect(activityGroupLabel(group.types)).toBe(
		"Reasoning summary, used tools, ran commands",
	);
});

test("only the current quota notice and its failed summary are replaced by a visible card", () => {
	const quota = {
		type: "assistant",
		error: "rate_limit",
		message: {
			content: [{ type: "text", text: "You've hit your 5-hour limit" }],
		},
	};
	const result = {
		type: "result",
		is_error: true,
		result: "",
		errors: [],
		total_cost_usd: 1,
		duration_ms: 50,
		num_turns: 1,
	};
	const timeline = buildTimeline([
		{ type: "local_user_message", id: "old", text: "First" },
		{ ...quota, uuid: "old-limit" },
		{ ...result, uuid: "old-failure" },
		{ type: "local_user_message", id: "new", text: "Next" },
		{
			type: "assistant",
			uuid: "quote",
			message: {
				model: "opus",
				content: [{ type: "text", text: "You've hit your 5-hour limit" }],
			},
		},
		{ ...quota, uuid: "new-limit" },
		{ ...result, uuid: "new-failure" },
		{ ...result, uuid: "other", errors: ["Connection lost"] },
	] as ClaudeStreamEvent[]);
	expect(itemsWithRecoveryCard(timeline.items, false)).toBe(timeline.items);
	expect(itemsWithRecoveryCard(timeline.items, true).map((i) => i.id)).toEqual([
		"old",
		"old-limit:0",
		"old-failure",
		"new",
		"quote:0",
		"other",
	]);
	expect(timeline.items).toHaveLength(8);
});

test("both layouts keep older stops and show the latest interruption only in its recovery panel", () => {
	const stop = {
		type: "user",
		message: {
			role: "user",
			content: [{ type: "text", text: "[Request interrupted by user]" }],
		},
	};
	const timeline = buildTimeline([
		{ type: "local_user_message", id: "first", text: "First" },
		{ ...stop, uuid: "older-stop" },
		{ type: "local_user_message", id: "second", text: "Second" },
		{ ...stop, uuid: "current-stop" },
	] as ClaudeStreamEvent[]);
	const visible = itemsWithRecoveryCard(
		timeline.items,
		false,
		timeline.turnRecovery,
	);
	for (const layoutItems of [visible, conversationItems(visible)])
		expect(layoutItems.map((item) => item.id)).toEqual([
			"first",
			"older-stop",
			"second",
		]);
	expect(itemsWithRecoveryCard(timeline.items, false)).toEqual(timeline.items);
});

describe("foldSummary", () => {
	test("counts each tool by its own verb and noun", () => {
		expect(
			foldSummary([call("Read", 1), call("Read", 2), call("Grep", 1)]),
		).toBe("Read 2 files, Searched 1 pattern");
	});

	test("keeps first-seen order rather than sorting", () => {
		expect(foldSummary([call("Grep", 1), call("Read", 1)])).toBe(
			"Searched 1 pattern, Read 1 file",
		);
	});

	/** Rewriting the list five times is still one list; a count would mislead. */
	test("does not count the todo list", () => {
		expect(foldSummary([call("TodoWrite", 1), call("TodoWrite", 2)])).toBe(
			"Updated todo list",
		);
	});

	test("falls back to a bare multiplier for an unmapped tool", () => {
		expect(foldSummary([call("Mystery", 1), call("Mystery", 2)])).toBe(
			"Mystery ×2",
		);
	});
});

describe("foldRuns", () => {
	test("returns every item untouched when folding is off", () => {
		const items = [call("Read", 1), call("Read", 2)];
		expect(foldRuns(items, false)).toEqual([
			{ kind: "item", item: items[0] as ToolItem },
			{ kind: "item", item: items[1] as ToolItem },
		]);
	});

	test("folds a consecutive run of bodyless calls", () => {
		const items = [call("Read", 1), call("Read", 2), call("Grep", 1)];
		const out = foldRuns(items, true);
		expect(out).toHaveLength(1);
		expect(out[0]?.kind).toBe("fold");
	});

	/** One call behind a "1 step" toggle costs a click and hides nothing. */
	test("leaves a run of one alone", () => {
		const out = foldRuns([call("Read", 1)], true);
		expect(out).toEqual([{ kind: "item", item: expect.anything() }]);
		expect(out[0]?.kind).toBe("item");
	});

	test("a tool with a body splits the run around it", () => {
		const out = foldRuns(
			[
				call("Read", 1),
				call("Read", 2),
				call("Bash", 1),
				call("Read", 3),
				call("Read", 4),
			],
			true,
		);
		expect(out.map((entry) => entry.kind)).toEqual(["fold", "item", "fold"]);
	});

	/**
	 * A running tool keeps its own row: the pulsing dot is how you can tell the
	 * agent has not stalled, and a summary line has nowhere to put it.
	 */
	test("never folds a call that is still running", () => {
		const out = foldRuns(
			[call("Read", 1), call("Read", 2, { status: "running" })],
			true,
		);
		expect(out.map((entry) => entry.kind)).toEqual(["item", "item"]);
	});

	/** The children ARE the body it is being folded for not having. */
	test("never folds a call with subagent children", () => {
		const parent = call("Read", 1);
		const groups = new Map([[parent.toolUseId, [call("Grep", 9)]]]);
		const out = foldRuns([parent, call("Read", 2)], true, groups);
		expect(out.map((entry) => entry.kind)).toEqual(["item", "item"]);
	});

	test("never folds a call still streaming as a draft", () => {
		const first = call("Read", 1);
		const out = foldRuns(
			[first, call("Read", 2)],
			true,
			undefined,
			new Set([first.id]),
		);
		expect(out.map((entry) => entry.kind)).toEqual(["item", "item"]);
	});
});
