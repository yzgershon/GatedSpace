import type { createToolPanels } from "renderer/routes/_authenticated/_dashboard/v2-workspace/$workspaceId/components/WorkspaceToolPanels/tool-panel-store";
import type { BrowserPaneData } from "renderer/routes/_authenticated/_dashboard/v2-workspace/$workspaceId/types";
import {
	linkedPaneId,
	type PreviewTab,
	previewTabSchema,
	type SessionRef,
} from "shared/linked-devices";
import { desktopRefs, type PaneLayout } from "./panes";

export function localToolKey(host: string | null, workspaceId: string) {
	return `gatedspace:workspace-tools:v1:${encodeURIComponent(host ?? "local")}:${workspaceId}`;
}

export const previewsChanged = "gatedspace:local-tool-layout";
export function notifyPreviewLayout() {
	window.dispatchEvent(new Event(previewsChanged));
}

/** Share only agent-owned tab descriptors. Never put guest URLs, favicons,
 * browser history, or frame data into a catalog or linked workspace layout. */
export function withPreviewTabs(
	refs: SessionRef[],
	workspaceId: string,
	raw: string | null,
) {
	if (!raw) return refs;
	try {
		const saved = JSON.parse(raw);
		if (saved?.version !== 1 || saved.layout?.version !== 1) return refs;
		const layout = saved.layout as PaneLayout;
		const sessions = new Map(refs.map((ref) => [ref.key, ref]));
		for (const side of desktopRefs(workspaceId, layout)) {
			if (!sessions.has(side.key)) sessions.set(side.key, side);
		}
		const tabs = new Map<string, PreviewTab[]>();
		for (const group of layout.tabs) {
			const side =
				saved.placement?.[group.id] === "bottom" ? saved.bottom : saved.right;
			for (const pane of Object.values(group.panes)) {
				if (pane.kind !== "browser") continue;
				const data = pane.data as BrowserPaneData;
				const owner = data.agentSessionKey;
				if (!owner || data.linkedPreview) continue;
				const title = (pane.titleOverride || data.pageTitle || "").trim();
				const result = previewTabSchema.safeParse({
					tabId: pane.id,
					title:
						!title || title === data.url || /:\/\//.test(title)
							? "Browser preview"
							: title.slice(0, 160),
					active:
						!!side?.open &&
						side.activeTabId === group.id &&
						(group.maximizedPaneId ?? group.activePaneId) === pane.id,
					revealId: data.agentRevealId,
				});
				if (!result.success) continue;
				const owned = tabs.get(owner) ?? [];
				owned.push(result.data);
				tabs.set(owner, owned);
			}
		}
		return [...sessions.values()].map((ref) => {
			const owned = tabs.get(`${ref.provider}:${ref.key}`);
			return owned
				? {
						...ref,
						previews: owned
							.sort((a, b) => Number(b.active) - Number(a.active))
							.slice(0, 16),
					}
				: ref;
		});
	} catch {
		return refs;
	}
}

type Tools = ReturnType<typeof createToolPanels>;

export function syncLinkedPreviewTitles(
	tools: Tools,
	machineId: string,
	ref: SessionRef,
) {
	if (!ref.previews?.length) return;
	const owner = linkedPaneId(machineId, ref.workspaceId, ref.key);
	for (const tab of tools.store.getState().tabs)
		for (const pane of Object.values(tab.panes)) {
			if (pane.kind !== "browser") continue;
			const data = pane.data as BrowserPaneData;
			const remote = data.linkedPreview;
			if (remote?.owner !== owner) continue;
			const title = ref.previews.find(
				(preview) => preview.tabId === remote.tabId,
			)?.title;
			if (title && data.pageTitle !== title)
				tools.store.getState().setPaneData({
					paneId: pane.id,
					data: { ...data, pageTitle: title },
				});
		}
}
export function showLinkedPreview(
	tools: Tools,
	machineId: string,
	ref: SessionRef,
	preview: PreviewTab,
) {
	const owner = linkedPaneId(machineId, ref.workspaceId, ref.key);
	for (const tab of tools.store.getState().tabs) {
		for (const pane of Object.values(tab.panes)) {
			if (pane.kind !== "browser") continue;
			const data = pane.data as BrowserPaneData;
			if (
				data.linkedPreview?.owner !== owner ||
				data.linkedPreview.tabId !== preview.tabId
			)
				continue;
			if (data.pageTitle !== preview.title)
				tools.store.getState().setPaneData({
					paneId: pane.id,
					data: { ...data, pageTitle: preview.title },
				});
			tools.select(tab.id, { focus: false });
			if (tab.maximizedPaneId && tab.maximizedPaneId !== pane.id)
				tools.store
					.getState()
					.toggleMaximizePane({ tabId: tab.id, paneId: tab.maximizedPaneId });
			tools.store.getState().setActivePane({ tabId: tab.id, paneId: pane.id });
			return;
		}
	}
	const tabId = tools.add(
		"right",
		{
			id: `linked-preview-${crypto.randomUUID()}`,
			kind: "browser",
			data: {
				url: "about:blank",
				pageTitle: preview.title,
				agentSessionKey: `${ref.provider}:${owner}`,
				linkedPreview: { owner, tabId: preview.tabId },
			},
		},
		false,
	);
	tools.select(tabId, { focus: false });
}

/** An explicit open/select can reveal the same page again. A new token,
 * title change or connection retry should not reopen a dismissed panel. */
export function activePreview(ref: SessionRef, seen: Map<string, string>) {
	const preview = ref.previews?.find((tab) => tab.active);
	if (!preview) return;
	const stamp = `${preview.tabId}:${preview.revealId ?? ""}`;
	if (seen.get(ref.key) === stamp) return;
	seen.set(ref.key, stamp);
	return preview;
}
