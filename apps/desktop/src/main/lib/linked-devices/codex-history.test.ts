import { expect, test } from "bun:test";
import type { CodexItem, CodexSessionState } from "shared/codex-session/types";
import { linkedCodexHistory, linkedCodexItem } from "./codex-history";

const key = "pane-test";
const threadId = "desktop-thread";
const turnId = "recorded-turn";
const image = `data:image/png;base64,${"A".repeat(4 * 1024 * 1024)}`;
const prompt: CodexItem = {
	id: "prompt",
	turnId,
	kind: "user",
	title: "User message",
	text: "Check these captures",
	images: [image, "https://example.invalid/view"],
	imagePaths: ["desktop.png"],
};
const capture: CodexItem = {
	id: "capture",
	turnId,
	kind: "activity",
	activityType: "browser",
	title: "Viewed a browser image",
	text: "Screenshot",
	images: [image],
	status: "completed",
};
function session(items: CodexItem[]): CodexSessionState {
	return {
		key,
		threadId,
		turnId,
		items,
		model: "test",
		effort: "high",
		cwd: "desktop",
		title: "Desktop session",
		status: "working",
		approvals: [
			{
				id: "q",
				title: "Review",
				detail: "Confirm first",
				method: "requestApproval",
				questions: [],
			},
		],
		permission: "read-only",
		historyCursor: "next-page",
		diff: "latest",
		contextTokens: 13,
		contextWindow: 10000,
		error: null,
		turns: [{ id: turnId, status: "inProgress", diff: "patch" }],
	};
}

test("a media-heavy session opens with the full timeline and no large image payloads", () => {
	const items = Array.from({ length: 40 }, (_, i) => ({
		...capture,
		id: String(i),
	}));
	const reply: CodexItem = {
		...prompt,
		id: "reply",
		kind: "assistant",
		text: "Done",
		images: undefined,
	};
	const original = session([prompt, ...items, reply]);
	const view = linkedCodexHistory(original);
	expect(Buffer.byteLength(JSON.stringify(view))).toBeLessThan(20_000);
	expect(view.items.map((item) => item.id)).toEqual(
		original.items.map((item) => item.id),
	);
	expect(view.items.at(-1)).toBe(reply);
	expect({ ...view, items: [] }).toEqual({ ...original, items: [] });
	expect(view.items[0]?.text).toBe(prompt.text);
	expect(view.items[0]?.imagePaths).toEqual(prompt.imagePaths);
	expect(view.items[0]?.linkedDetails).toEqual({ threadId, imageCount: 2 });
	expect(view.items[1]?.images).toBeUndefined();
	expect(original.items[1]?.images?.[0]).toBe(image);
	expect(original.items[0]?.linkedDetails).toBeUndefined();
	const request = { key, threadId, turnId, itemId: prompt.id };
	expect(
		linkedCodexItem(original, { ...request, imageIndex: 1 }).images,
	).toEqual(["https://example.invalid/view"]);
	expect(
		linkedCodexItem(original, { ...request, imageIndex: 0 }).images?.[0],
	).toBe(image);
	expect(linkedCodexItem(original, { ...request, itemId: "33" })).toBe(
		items[33],
	);
});

test("expanded output remains exact and live activities, approvals and file reviews are intact", () => {
	const command = "echo ".repeat(10_000);
	const output = {
		...capture,
		images: undefined,
		activityType: "commandExecution",
		input: command,
		text: "result🌘".repeat(5000),
		command,
		title: command,
		changes: [{ path: "a", kind: "add", diff: "+hello" }],
	};
	const live = { ...output, id: "live", status: "inProgress" };
	const original = session([output, live]);
	const view = linkedCodexHistory(original);
	expect(view.items[1]).toBe(live);
	expect(view.items[0]?.changes).toEqual(output.changes);
	expect(view.items[0]?.text).toBe("");
	expect(view.items[0]?.command?.length).toBeLessThan(520);
	expect(view.items[0]?.input).toBeUndefined();
	expect(
		linkedCodexItem(original, { key, threadId, turnId, itemId: output.id }),
	).toBe(output);
	expect(output.title).toBe(command);
	expect(original.approvals).toEqual(view.approvals);
	expect(linkedCodexHistory({ ...original, threadId: null }).items[0]).toBe(
		output,
	);
});

test("deferred reads stay scoped to the active pane, thread, turn, item and image", () => {
	const state = session([prompt, capture]);
	const request = { key, threadId, turnId, itemId: capture.id };
	for (const patch of [
		{ key: "other" },
		{ threadId: "new" },
		{ turnId: "different" },
		{ itemId: "desktop.png" },
		{ imageIndex: 0 },
		{ itemId: prompt.id },
		{ itemId: prompt.id, imageIndex: 2 },
		{ itemId: prompt.id, imageIndex: -1 },
	])
		expect(() => linkedCodexItem(state, { ...request, ...patch })).toThrow();
	expect(() => linkedCodexItem(undefined, request)).toThrow();
});
