import { expect, test } from "bun:test";
import { createWorkspaceStore } from "@superset/panes";
import { resolveSessionRename } from "main/lib/linked-devices/access";
import { SessionNameStore } from "main/lib/session-names/store";
import type { PaneViewerData } from "renderer/routes/_authenticated/_dashboard/v2-workspace/$workspaceId/types";
import {
	emptyLinkStatus,
	type LinkedStatus,
	linkedPaneId,
	type SessionRef,
} from "shared/linked-devices";
import type { SessionNamesSnapshot } from "shared/session-names";
import { appendSessions, type PaneLayout, sessionPane } from "./panes";
import { sessionRenameOperation, workspaceRenameTarget } from "./rename";

const machineId = "desktop";
const workspaceId = "checkout";
const key = `pane-${crypto.randomUUID()}`;
const paneId = linkedPaneId(machineId, workspaceId, key);
const desktop = { id: "peer", name: "Build PC", machineId, cacheId: "private" };
const proxyUrl = "http://127.0.0.1:4567";
const status: LinkedStatus = {
	...emptyLinkStatus,
	desktop,
	online: true,
	proxy: { url: proxyUrl, token: "fixture" },
	catalog: {
		machineId,
		workspaceReady: true,
		supportsRename: true,
		sessions: [],
	},
};
const workspace = {
	hostId: machineId,
	projectId: "project",
	linkedComputer: desktop.name,
	id: workspaceId,
	type: "main" as const,
};
const local = { ...workspace, hostId: "laptop", linkedComputer: undefined };

test("linked checkouts rename project metadata, worktrees rename only their own row", () => {
	const rows = [local, workspace];
	expect(
		workspaceRenameTarget(status, workspace, rows, " Dev desktop "),
	).toEqual({
		url: proxyUrl,
		kind: "project",
		input: { projectId: "project", name: "Dev desktop" },
	});
	const tree = { ...workspace, type: "worktree" as const };
	expect(workspaceRenameTarget(status, tree, [tree], "Review")).toEqual({
		url: proxyUrl,
		kind: "workspace",
		input: { id: workspaceId, name: "Review" },
	});
	expect(() =>
		workspaceRenameTarget(status, workspace, [local], "Bad"),
	).toThrow();
	expect(() => workspaceRenameTarget(status, local, rows, "Bad")).toThrow();
	expect(() => workspaceRenameTarget(status, workspace, rows, " ")).toThrow();
});

test("a stale, offline, or outdated pair never sends the rename to another computer", () => {
	for (const state of [
		{ ...status, online: false },
		{ ...status, desktop: null },
		{ ...status, proxy: null },
		{ ...status, catalog: { machineId, workspaceReady: true, sessions: [] } },
		{
			...status,
			catalog: {
				machineId: "replacement",
				sessions: [],
				workspaceReady: true,
				supportsRename: true,
			},
		},
	]) {
		expect(() =>
			workspaceRenameTarget(state, workspace, [workspace], "Dev"),
		).toThrow();
		expect(() => sessionRenameOperation(state, paneId, "New")).toThrow();
	}
});
for (const provider of ["codex", "claude", "gemini", "ollama"] as const) {
	test(
		provider +
			" rename persists on the host, replaces old aliases and converges after reconnect",
		() => {
			const ref: SessionRef = {
				key,
				provider,
				workspaceId,
				title: "Old",
				sessionId: provider === "ollama" ? undefined : "conversation",
			};
			const state = {
				...status,
				catalog: {
					machineId,
					workspaceReady: true,
					supportsRename: true,
					sessions: [ref],
				},
			};
			const op = sessionRenameOperation(state, paneId, "  Review   work ", ref);
			expect(op.machineId).toBe(machineId);
			expect(op.path).toBe("linkedSession.rename");
			expect(() =>
				sessionRenameOperation(state, paneId, "Bad", {
					...ref,
					sessionId: "stale",
				}),
			).toThrow();
			const rename = resolveSessionRename(op.input, new Map([[key, ref]]));
			let saved: SessionNamesSnapshot = { names: {}, aliases: {} };
			const load = () =>
				new SessionNameStore({
					load: () => saved,
					save: (value) => {
						saved = structuredClone(value);
					},
					legacy: () => null,
					mirror: () => {},
					generate: async () => null,
				});
			load().rename(rename.ref, rename.title);
			const title = load().get(rename.ref);
			expect(title).toBe("Review work");
			const empty: PaneLayout = { version: 1, tabs: [], activeTabId: null };
			const laptop = appendSessions(empty, [ref], machineId);
			const aliased = {
				...laptop,
				tabs: laptop.tabs.map((tab) => ({
					...tab,
					titleOverride: "Local alias",
				})),
			};
			const nextRef = { ...ref, title: title ?? "", manualTitle: true };
			const next = appendSessions(aliased, [nextRef], machineId);
			expect(next.activeTabId).toBe(aliased.activeTabId);
			expect(next.tabs).toHaveLength(1);
			expect(next.tabs[0]?.titleOverride).toBe("Review work");
			expect(next.tabs[0]?.panes[paneId]?.data).toMatchObject({
				linkedTitle: "Review work",
			});
			expect(appendSessions(next, [nextRef], machineId)).toBe(next);
		},
	);
}

test("manual session names reach split panes without changing their group name", () => {
	const left: SessionRef = {
		provider: "codex",
		workspaceId,
		key,
		title: "Old",
	};
	const right: SessionRef = {
		...left,
		key: `pane-${crypto.randomUUID()}`,
		provider: "claude",
		title: "Other",
	};
	const store = createWorkspaceStore<PaneViewerData>();
	store.getState().addTab({
		panes: [sessionPane(left, machineId), sessionPane(right, machineId)],
		titleOverride: "Keep my group",
	});
	const { version, tabs, activeTabId } = store.getState();
	const group = { version, tabs, activeTabId };
	const updated = appendSessions(
		group,
		[{ ...left, title: "Shared", manualTitle: true }],
		machineId,
	);
	expect(updated.tabs[0].titleOverride).toBe("Keep my group");
	expect(updated.tabs[0].panes[paneId].data).toMatchObject({
		linkedTitle: "Shared",
	});
	expect(
		updated.tabs[0].panes[linkedPaneId(machineId, workspaceId, right.key)].data,
	).toMatchObject({ linkedTitle: "Other" });
});
