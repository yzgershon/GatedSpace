import {
	type BrowserPanelRequest,
	type BrowserPanelResult,
	browserUrlKey,
} from "shared/agent-browser";
import type { BrowserPaneData } from "../../types";
import type { createToolPanels } from "./tool-panel-store";

export function openAgentBrowserTab(
	tools: ReturnType<typeof createToolPanels>,
	request: BrowserPanelRequest,
	prepare?: (paneId: string, data: BrowserPaneData) => void,
): BrowserPanelResult {
	const known = new Set(request.knownPaneIds);
	const owned = () =>
		tools.store.getState().tabs.flatMap((tab) =>
			Object.values(tab.panes).flatMap((pane) => {
				if (pane.kind !== "browser") return [];
				const data = pane.data as BrowserPaneData;
				if (data.linkedPreview) return [];
				if (
					data.agentSessionKey !== request.sessionKey &&
					(data.agentSessionKey || !known.has(pane.id))
				)
					return [];
				return [{ tab, pane, data }];
			}),
		);
	const list = () =>
		owned().map(({ tab, pane, data }) => {
			const side = tools.state.getState().placement[tab.id] ?? "right";
			const panel = tools.state.getState()[side];
			return {
				tabId: pane.id,
				url: data.url,
				title: pane.titleOverride ?? data.pageTitle ?? data.url,
				active:
					panel.open &&
					panel.activeTabId === tab.id &&
					(!tab.maximizedPaneId || tab.maximizedPaneId === pane.id) &&
					tab.activePaneId === pane.id,
			};
		});
	if (request.action === "list") return { tabs: list() };
	const url = browserUrlKey(request.url ?? "");
	if (request.action === "open" && !url)
		throw new Error("Supply an HTTP, HTTPS, or saved preview URL.");
	// Search only this agent's tabs. A matching page in another session must
	// never silently grant that session's browser access to the caller.
	const existing = request.paneId
		? owned().find(({ pane }) => pane.id === request.paneId)
		: owned().find(({ data }) => browserUrlKey(data.url) === url);
	if (existing) {
		const { tab, pane, data } = existing;
		if (request.action === "prepare") {
			prepare?.(pane.id, data);
			return { paneId: pane.id, reused: true, tabs: list() };
		}
		if (data.agentRevealId !== request.requestId)
			tools.store.getState().setPaneData({
				paneId: pane.id,
				data: {
					...data,
					agentSessionKey: request.sessionKey,
					agentRevealId: request.requestId,
				},
			});
		tools.select(tab.id, { focus: false });
		if (tab.maximizedPaneId && tab.maximizedPaneId !== pane.id)
			tools.store.getState().toggleMaximizePane({
				tabId: tab.id,
				paneId: tab.maximizedPaneId,
			});
		tools.store.getState().setActivePane({ tabId: tab.id, paneId: pane.id });
		return {
			paneId: pane.id,
			reused: request.action === "select" || browserUrlKey(data.url) === url,
			tabs: list(),
		};
	}
	if (request.action === "select" || request.action === "prepare")
		throw new Error(
			"Browser tab is closed. Use browser_tabs to find an open tab.",
		);
	if (request.paneId && tools.store.getState().getPane(request.paneId))
		throw new Error("This browser tab belongs to another session.");
	const paneId = request.paneId ?? `agent-browser-${crypto.randomUUID()}`;
	// Let the page reflow at the user's panel width. Device emulation is opt-in.
	const tabId = tools.add(
		"right",
		{
			id: paneId,
			kind: "browser",
			data: {
				url: url as string,
				previewMode: "responsive",
				agentSessionKey: request.sessionKey,
				agentRevealId: request.requestId,
			},
		},
		false,
	);
	tools.select(tabId, { focus: false });
	return { paneId, reused: false, tabs: list() };
}
