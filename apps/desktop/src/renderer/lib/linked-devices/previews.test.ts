import { expect, test } from "bun:test";
import { openAgentBrowserTab } from "renderer/routes/_authenticated/_dashboard/v2-workspace/$workspaceId/components/WorkspaceToolPanels/agent-browser-tab";
import { createToolPanels } from "renderer/routes/_authenticated/_dashboard/v2-workspace/$workspaceId/components/WorkspaceToolPanels/tool-panel-store";
import { linkedPaneId, type SessionRef } from "shared/linked-devices";
import { activePreview, showLinkedPreview, withPreviewTabs } from "./previews";

const key = `pane-${crypto.randomUUID()}`;
const workspaceId = "project";
const ref: SessionRef = { key, workspaceId, provider: "codex", title: "Test" };
const storage = new Map<string, string>();
const make = (id: string) =>
	createToolPanels({
		key: id,
		storage: {
			getItem: (k) => storage.get(k) ?? null,
			setItem: (k, v) => {
				storage.set(k, v);
			},
		},
		createTerminal: async () => "term",
	});
test("only owned desktop previews mirror, in the right panel without stealing laptop focus", () => {
	const host = make("desktop");
	const flush = host.connect();
	host.add("right", {
		kind: "browser",
		data: { url: "https://private.example.org", pageTitle: "Manual tab" },
	});
	const request = {
		requestId: crypto.randomUUID(),
		action: "open" as const,
		sessionKey: `codex:${key}`,
		workspaceId,
		url: "http://localhost:4173/confidential?access=secret",
		knownPaneIds: [],
	};
	const { paneId } = openAgentBrowserTab(host, request);
	if (!paneId) throw new Error("Expected browser tab");
	flush();
	const list = withPreviewTabs(
		[ref],
		workspaceId,
		storage.get("desktop") ?? null,
	);
	expect(JSON.stringify(list)).not.toContain("secret");
	expect(JSON.stringify(list)).not.toContain("private.example");
	expect(list[0]?.previews).toEqual([
		{
			tabId: paneId,
			active: true,
			revealId: request.requestId,
			title: "Browser preview",
		},
	]);
	const desktop = list[0] as SessionRef;
	const seen = new Map<string, string>();
	const preview = activePreview(desktop, seen);
	if (!preview) throw Error("Expected preview");
	const laptop = make("laptop");
	const save = laptop.connect();
	showLinkedPreview(laptop, "host", desktop, preview);
	expect(laptop.state.getState().focus).toBe("main");
	expect(laptop.state.getState().right.open).toBe(true);
	const tab = laptop.store.getState().tabs[0];
	const pane = Object.values(tab?.panes ?? {})[0];
	expect(pane?.data).toMatchObject({
		url: "about:blank",
		linkedPreview: {
			owner: linkedPaneId("host", workspaceId, key),
			tabId: paneId,
		},
	});
	laptop.setOpen("right", false);
	expect(activePreview({ ...desktop, title: "Updated" }, seen)).toBeUndefined();
	expect(laptop.state.getState().right.open).toBe(false);
	const restored = make("desktop");
	const saveHost = restored.connect();
	openAgentBrowserTab(restored, {
		...request,
		requestId: crypto.randomUUID(),
		action: "select",
		paneId,
	});
	saveHost();
	const next = withPreviewTabs(
		[ref],
		workspaceId,
		storage.get("desktop") ?? null,
	)[0];
	if (!next) throw Error("Missing saved session");
	expect(activePreview(next, seen)?.tabId).toBe(paneId);
	showLinkedPreview(laptop, "host", next, { ...preview, title: "New title" });
	expect(laptop.store.getState().tabs.length).toBe(1);
	expect(laptop.state.getState().right.open).toBe(true);
	expect(
		openAgentBrowserTab(laptop, {
			...request,
			action: "list",
			knownPaneIds: pane ? [pane.id] : [],
		}).tabs,
	).toHaveLength(0);
	save();
	expect(storage.get("laptop")).not.toContain("localhost");
	expect(storage.get("laptop")).not.toContain("secret");
	expect(make("laptop").store.getState().tabs.length).toBe(1);
});
test("unreadable saved tool metadata cannot remove the host's sessions", () => {
	for (const raw of [
		null,
		"{",
		JSON.stringify({ version: 1, layout: { version: 1, tabs: null } }),
	]) {
		expect(withPreviewTabs([ref], workspaceId, raw)).toEqual([ref]);
	}
});
