import type { WorkspaceStore } from "@superset/panes";
import { toast } from "@superset/ui/sonner";
import { useCallback } from "react";
import { placeLaunchedPanes } from "renderer/routes/_authenticated/_dashboard/v2-workspace/$workspaceId/hooks/useWorkspacePaneOpeners/place-launched-panes";
import type { PaneViewerData } from "renderer/routes/_authenticated/_dashboard/v2-workspace/$workspaceId/types";
import type { PresetLaunchOptions } from "renderer/stores/tabs/preset-launch";
import type { SessionRef } from "shared/linked-devices";
import { create } from "zustand";
import type { StoreApi } from "zustand/vanilla";
import { sessionPane } from "./panes";
import { openDesktopSession } from "./store";

// A sidebar click can request this before navigation has mounted the toolbar.
export const useDesktopSessionMenu = create<string | null>(() => null);

// The catalog notification can beat the response to a launch. Leave placement
// to the initiating tab until its request completes, even if focus changed.
export const useLinkedLaunches = create<ReadonlySet<string>>(() => new Set());
function setLaunch(id: string, pending: boolean) {
	const next = new Set(useLinkedLaunches.getState());
	if (pending) next.add(id);
	else next.delete(id);
	useLinkedLaunches.setState(next, true);
}

export async function placeDesktopSideSession(
	machineId: string,
	workspaceId: string,
	provider: SessionRef["provider"],
	place: (pane: ReturnType<typeof sessionPane>) => void,
) {
	const id = `side:${workspaceId}`;
	if (useLinkedLaunches.getState().has(id)) return;
	setLaunch(id, true);
	try {
		const ref = await openDesktopSession(machineId, workspaceId, provider);
		place(sessionPane(ref, machineId));
	} finally {
		setLaunch(id, false);
	}
}

export function useDesktopLauncher(
	store: StoreApi<WorkspaceStore<PaneViewerData>>,
	machineId: string,
	workspaceId: string,
) {
	return useCallback(
		async (
			source: SessionRef | SessionRef["provider"],
			options?: PresetLaunchOptions,
		) => {
			const before = store.getState();
			const active = before.getActivePane();
			const target =
				options?.paneTarget ??
				(options?.target === "active-pane" && active
					? { tabId: active.tabId, paneId: active.pane.id }
					: undefined);
			const tabId =
				options?.target === "active-tab" ? before.activeTabId : null;
			const launchId = target
				? workspaceId +
					":" +
					target.paneId +
					":" +
					(typeof source === "string" ? source : source.key)
				: crypto.randomUUID();
			if (useLinkedLaunches.getState().has(launchId)) return;
			setLaunch(launchId, true);
			try {
				const ref =
					typeof source === "string"
						? await openDesktopSession(machineId, workspaceId, source)
						: source;
				if (ref.workspaceId !== workspaceId)
					throw new Error(
						"This conversation belongs to a different workspace.",
					);
				const pane = sessionPane(ref, machineId);
				const state = store.getState();
				const existing = state.getPane(pane.id);
				if (existing) {
					state.setActiveTab(existing.tabId);
					state.setActivePane({ tabId: existing.tabId, paneId: pane.id });
				} else if (tabId && state.getTab(tabId)) state.addPane({ tabId, pane });
				else placeLaunchedPanes<PaneViewerData>(store, [pane], target);
			} catch (err) {
				toast.error(
					err instanceof Error
						? err.message
						: "Couldn’t open this desktop session.",
				);
			} finally {
				setLaunch(launchId, false);
			}
		},
		[store, machineId, workspaceId],
	);
}
