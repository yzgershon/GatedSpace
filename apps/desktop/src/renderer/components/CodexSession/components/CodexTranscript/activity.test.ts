import { expect, test } from "bun:test";
import {
	activityGroupLabel,
	groupTranscriptActivity,
} from "renderer/components/SessionConversation/activity-groups";
import type { CodexItem, CodexSessionState } from "shared/codex-session/types";
import {
	activeWorkLabel,
	activityLabel,
	codexActivityType,
	diffStats,
	type TranscriptTurn,
	transcriptTurns,
} from "./activity";

test("live heading describes current observable work and ignores completed tools", () => {
	const turn: TranscriptTurn = {
		id: "t",
		users: [],
		work: [],
		answers: [],
		active: true,
	};
	expect(activeWorkLabel(turn)).toBe("Thinking");
	turn.work.push({
		id: "cmd",
		turnId: "t",
		kind: "activity",
		activityType: "commandExecution",
		status: "inProgress",
		title: "",
		text: "",
	});
	expect(activeWorkLabel(turn)).toBe("Running commands");
	turn.work[0].status = "completed";
	expect(activeWorkLabel(turn)).toBe("Thinking");
	turn.answers.push({
		id: "answer",
		turnId: "t",
		kind: "assistant",
		title: "",
		text: "Result",
		status: "inProgress",
	});
	expect(activeWorkLabel(turn)).toBe("Writing response");
	turn.work.push({
		id: "browser",
		turnId: "t",
		kind: "activity",
		activityType: "browser",
		status: "inProgress",
		title: "",
		text: "",
	});
	expect(activeWorkLabel(turn)).toBe("Using the browser");
});

test("compaction takes precedence over overlapping work until the item completes", () => {
	const compact: CodexItem = {
		id: "compact",
		turnId: "t",
		kind: "activity",
		activityType: "contextCompaction",
		title: "Conversation compacted",
		text: "",
		status: "inProgress",
	};
	const turn: TranscriptTurn = {
		id: "t",
		users: [],
		work: [compact],
		answers: [],
		active: true,
	};
	expect(activeWorkLabel(turn)).toBe("Compacting");
	expect(activityLabel(compact, true)).toBe("Compacting");
	turn.work.push({ ...compact, id: "cmd", activityType: "commandExecution" });
	expect(activeWorkLabel(turn)).toBe("Compacting");
	compact.status = "completed";
	expect(activeWorkLabel(turn)).toBe("Running commands");
	expect(activityLabel(compact)).toBe("Conversation compacted");
	expect(groupTranscriptActivity(turn.work, codexActivityType)).toHaveLength(1);
});

test("Desktop groups preserve commentary order and leave final answers outside collapsed work", () => {
	const items: CodexItem[] = [
		{ id: "u", turnId: "t", kind: "user", text: "Fix", title: "" },
		{
			id: "a",
			turnId: "t",
			kind: "assistant",
			phase: "commentary",
			text: "Checking",
			title: "",
		},
		{
			id: "c",
			turnId: "t",
			kind: "activity",
			activityType: "commandExecution",
			text: "ok",
			title: "Run",
		},
		{
			id: "r",
			turnId: "t",
			kind: "activity",
			activityType: "reasoning",
			text: "",
			title: "Summary",
		},
		{
			id: "f",
			turnId: "t",
			kind: "activity",
			activityType: "fileChange",
			text: "diff",
			title: "Edited",
		},
		{
			id: "end",
			turnId: "t",
			kind: "assistant",
			phase: "final_answer",
			text: "Done",
			title: "",
		},
	];
	const turns = transcriptTurns({ items, status: "idle" } as CodexSessionState);
	const turn = turns[0];
	expect(turn.answers.map((i) => i.id)).toEqual(["end"]);
	expect(turn.users.map((i) => i.id)).toEqual(["u"]);
	const entries = groupTranscriptActivity(turn.work, codexActivityType);
	expect(
		entries.map((entry) =>
			entry.kind === "item"
				? [entry.item.id]
				: entry.items.map((item) => item.id),
		),
	).toEqual([["a"], ["c", "f"]]);
	const group = entries[1];
	expect(group?.kind === "activity" && activityGroupLabel(group.types)).toBe(
		"Ran commands, edited files",
	);
});

test("optimistic user prompt and waiting activity belong to one turn before acknowledgement", () => {
	const items: CodexItem[] = [
		{
			id: "local-user-1",
			turnId: "",
			kind: "user",
			title: "",
			text: "Visible prompt",
		},
	];
	const turns = transcriptTurns({
		items,
		status: "working",
		turnId: null,
		workingSince: 1000,
	} as CodexSessionState);
	expect(turns).toHaveLength(1);
	expect(turns[0]).toMatchObject({ active: true, timing: { startedAt: 1000 } });
	expect(turns[0].users[0].text).toBe("Visible prompt");
});

test("diff counts exclude patch headers", () => {
	expect(
		diffStats([
			{
				path: "a",
				kind: "update",
				diff: "--- a\n+++ b\n@@ -1 +1 @@\n-one\n+two\n+three",
			},
		]),
	).toEqual({ added: 2, removed: 1 });
});
