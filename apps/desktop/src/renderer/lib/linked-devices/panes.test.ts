import { expect, test } from "bun:test";
import { workspaceSessions } from "renderer/routes/_authenticated/_dashboard/v2-workspace/$workspaceId/hooks/usePublishWorkspaceGroups/workspace-sessions";
import type { ClaudeStreamEvent } from "shared/claude-session/events";
import { historyBeforeLive } from "shared/linked-claude";
import { linkedPaneId, type SessionRef } from "shared/linked-devices";
import { appendSessions, desktopRefs, type PaneLayout } from "./panes";
import { mapLinkedResult } from "./session-link";

const empty: PaneLayout = { version: 1, tabs: [], activeTabId: null };
const workspaceId = "work";
const refs: SessionRef[] = (
	["claude", "codex", "gemini", "ollama"] as const
).map((provider) => ({
	provider,
	key: `pane-${crypto.randomUUID()}`,
	workspaceId,
	title: `${provider} test`,
}));

test("the desktop publishes all agent types, one copy each and no laptop references", () => {
	const desktop = appendSessions(empty, refs);
	expect(desktop.tabs).toHaveLength(4);
	const published = desktopRefs(workspaceId, desktop);
	expect(published.map((r) => r.key).sort()).toEqual(
		refs.map((r) => r.key).sort(),
	);
	expect(published.map((r) => r.title).sort()).toEqual(
		refs.map((r) => r.title).sort(),
	);
	expect(appendSessions(desktop, refs)).toBe(desktop);
	const laptop = appendSessions(empty, published, "host");
	expect(desktopRefs(workspaceId, laptop)).toEqual([]);
	expect(appendSessions(laptop, published, "host")).toBe(laptop);
});

test("automatic desktop titles follow the session and leave laptop aliases alone", () => {
	const ref = refs[1];
	if (!ref) throw new Error("Missing test session");
	const before = appendSessions(empty, [ref], "host");
	const renamed = appendSessions(
		before,
		[{ ...ref, title: "New title" }],
		"host",
	);
	expect(renamed.tabs[0]?.titleOverride).toBe("New title");
	const custom = {
		...renamed,
		tabs: renamed.tabs.map((tab) => ({ ...tab, titleOverride: "My label" })),
	};
	expect(
		appendSessions(custom, [{ ...ref, title: "Another change" }], "host")
			.tabs[0]?.titleOverride,
	).toBe("My label");
});

test("a newly launched laptop tab follows its desktop title until renamed locally", () => {
	const ref = refs[1];
	if (!ref) throw new Error("Missing test session");
	const before = appendSessions(empty, [ref], "host");
	const laptop = {
		...before,
		tabs: before.tabs.map((tab) => ({ ...tab, titleOverride: undefined })),
	};
	const [tab] = appendSessions(
		laptop,
		[{ ...ref, title: "Desktop proof" }],
		"host",
	).tabs;
	if (!tab) throw new Error("Missing tab");
	const ids = Object.keys(tab.panes);
	expect(workspaceSessions(tab, ids)[0]?.title).toBe("Desktop proof");
	expect(
		workspaceSessions({ ...tab, titleOverride: "My label" }, ids)[0]?.title,
	).toBe("My label");
});

test("the provider can bind a background desktop pane after the laptop launch returns", () => {
	const ref = refs[0];
	if (!ref) throw new Error("Missing test session");
	const before = appendSessions(empty, [ref]);
	const after = appendSessions(before, [
		{ ...ref, sessionId: "conversation-one" },
	]);
	expect(after.tabs).toHaveLength(1);
	expect(after.activeTabId).toBe(before.activeTabId);
	expect(after.tabs[0]?.panes[ref.key]?.data).toMatchObject({
		linkedLaunch: true,
		resumeSessionId: "conversation-one",
	});
	expect(desktopRefs(workspaceId, after)[0]?.sessionId).toBe(
		"conversation-one",
	);
	expect(
		appendSessions(after, [{ ...ref, sessionId: "conversation-one" }]),
	).toBe(after);
});

test("attaching new sessions preserves laptop focus and keeps provider IDs inside messages intact", () => {
	const ref = refs[1];
	if (!ref) throw new Error("Missing test session");
	const old = appendSessions(empty, [ref], "host");
	const next = appendSessions(old, refs, "host");
	expect(next.activeTabId).toBe(old.activeTabId);
	const id = linkedPaneId("host", workspaceId, ref.key);
	const event = { key: ref.key, nested: { key: ref.key } };
	expect(mapLinkedResult(event, id)).toEqual({ ...event, key: id });
	expect(mapLinkedResult({ key: "other" }, id)).toEqual({ key: "other" });
});

test("Claude transcript replay removes overlapping history by UUID or prompt time, including repeated prompts", () => {
	const archived = [
		{ type: "assistant", uuid: "previous" },
		{ type: "user", uuid: "input", timestamp: "2026-12-16T00:00:01Z" },
		{ type: "assistant", uuid: "reply" },
	] as unknown as ClaudeStreamEvent[];
	const live = [
		{ type: "local_user_message", at: Date.parse("2026-12-16T00:00:00Z") },
		{ type: "assistant", uuid: "reply" },
	] as unknown as ClaudeStreamEvent[];
	expect(historyBeforeLive(archived, live)).toEqual(archived.slice(0, 1));
	expect(historyBeforeLive(archived, live.slice(1))).toEqual(
		archived.slice(0, 2),
	);
	expect(historyBeforeLive(archived, [])).toBe(archived);
});
