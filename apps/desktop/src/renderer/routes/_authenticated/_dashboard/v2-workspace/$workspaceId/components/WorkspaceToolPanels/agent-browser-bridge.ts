import {
	localToolKey,
	notifyPreviewLayout,
} from "renderer/lib/linked-devices/previews";
import { reconnectingSubscription } from "renderer/lib/reconnecting-subscription";
import { electronTrpcClient } from "renderer/lib/trpc-client";
import type {
	BrowserPanelRequest,
	BrowserPanelResult,
} from "shared/agent-browser";
import { browserRuntimeRegistry } from "../../hooks/usePaneRegistry/components/BrowserPane/browserRuntimeRegistry";
import type { BrowserPaneData } from "../../types";
import { openAgentBrowserTab } from "./agent-browser-tab";
import { createToolPanels } from "./tool-panel-store";

type Tools = ReturnType<typeof createToolPanels>;
interface Bridge {
	key: string;
	mounted?: Tools;
	leases: number;
	stop: () => void;
}
const bridges = new Map<string, Bridge>();

/** One responder per local workspace, shared between the visible workspace
 * and the linked host. No subscription to a laptop's local agent bus from a
 * linked view, even if the two workspaces happen to have the same ID. */
export function connectBrowserPanel(
	workspaceId: string,
	host: string | null,
	mounted?: Tools,
) {
	const key = localToolKey(host, workspaceId);
	let bridge = bridges.get(workspaceId);
	if (!bridge) {
		const created: Bridge = { key, mounted, leases: 0, stop: () => {} };
		bridges.set(workspaceId, created);
		created.stop = reconnectingSubscription<BrowserPanelRequest>(
			(observer) =>
				electronTrpcClient.browser.agentOpenRequests.subscribe(
					{ workspaceId },
					observer,
				),
			(request) => respond(created, request),
		);
		bridge = created;
	}
	bridge.leases++;
	if (mounted) bridge.mounted = mounted;
	return () => {
		if (mounted && mounted === bridge.mounted) bridge.mounted = undefined;
		if (--bridge.leases === 0) {
			bridges.delete(workspaceId);
			bridge.stop();
		}
	};
}

// Background workspaces have no React pane. Read their current layout on
// demand, then flush the synchronous change before returning. Never save a
// stale hidden store over the user's active workspace after navigation.
function withTools<T>(bridge: Bridge, run: (tools: Tools) => T) {
	if (bridge.mounted) return run(bridge.mounted);
	const saved = window.localStorage.getItem(bridge.key);
	const tools = createToolPanels({
		key: bridge.key,
		storage: window.localStorage,
		onLayoutSaved: notifyPreviewLayout,
		createTerminal: async () => {
			throw new Error("Only browser tabs are available here.");
		},
	});
	// A visible workspace can recover a damaged layout. A read from a
	// background agent must never replace an unreadable layout with an empty one.
	if (saved) {
		const panel = JSON.parse(saved);
		if (
			panel?.version !== 1 ||
			panel.layout?.version !== 1 ||
			!Array.isArray(panel.layout.tabs) ||
			panel.layout.tabs.length !== tools.store.getState().tabs.length
		)
			throw new Error(
				"Reopen the workspace on the desktop to restore its sidebar.",
			);
	}
	const disconnect = tools.connect();
	try {
		return run(tools);
	} finally {
		disconnect();
	}
}

async function respond(bridge: Bridge, request: BrowserPanelRequest) {
	const { workspaceId, requestId } = request;
	let result: BrowserPanelResult | undefined;
	let failure: string | undefined;
	const prepare = (paneId: string, data: BrowserPaneData) => {
		browserRuntimeRegistry.prepareForAgent(
			paneId,
			data,
			(state) => {
				const current = bridges.get(workspaceId);
				if (!current || current.key !== bridge.key) return;
				try {
					withTools(current, (tools) => {
						const pane = tools.store.getState().getPane(paneId)?.pane;
						if (pane?.kind === "browser")
							tools.store.getState().setPaneData({
								paneId,
								data: {
									...pane.data,
									url: state.url,
									pageTitle: state.pageTitle,
									faviconUrl: state.faviconUrl,
								},
							});
					});
				} catch {
					// An unavailable layout must not crash the webview's title callback.
					console.warn("Could not save a background browser tab.");
				}
			},
			request.mirroring,
			request.viewport,
		);
	};
	try {
		result = withTools(bridge, (tools) => {
			const opened = openAgentBrowserTab(tools, request, prepare);
			if (!bridge.mounted && opened.paneId && request.action !== "prepare") {
				const pane = tools.store.getState().getPane(opened.paneId)?.pane;
				if (pane?.kind === "browser")
					prepare(pane.id, pane.data as BrowserPaneData);
			}
			return opened;
		});
	} catch (error) {
		failure = error instanceof Error ? error.message : String(error);
	}
	// A failed ack reconnects and replays this idempotent request.
	await electronTrpcClient.browser.agentOpened.mutate({
		workspaceId,
		requestId,
		result,
		error: failure,
	});
}
