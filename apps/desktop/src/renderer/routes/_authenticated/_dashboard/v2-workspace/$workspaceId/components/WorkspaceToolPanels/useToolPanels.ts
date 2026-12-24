import { useEffect, useMemo, useRef } from "react";
import { placeDesktopSideSession } from "renderer/lib/linked-devices/launch";
import {
	applyLinkedTitle,
	linkedToolKey,
} from "renderer/lib/linked-devices/panes";
import {
	activePreview,
	localToolKey,
	notifyPreviewLayout,
	showLinkedPreview,
	syncLinkedPreviewTitles,
} from "renderer/lib/linked-devices/previews";
import {
	scheduleLinkedViewFlush,
	useDeviceLinks,
} from "renderer/lib/linked-devices/store";
import { linkedPaneId } from "shared/linked-devices";
import type { TerminalLauncher } from "../../hooks/useV2TerminalLauncher";
import type { SessionPaneData } from "../../types";
import { connectBrowserPanel } from "./agent-browser-bridge";
import { createToolPanels } from "./tool-panel-store";

export function useToolPanels(
	workspaceId: string,
	host: string | null,
	launcher: TerminalLauncher,
	getSessionData?: () => SessionPaneData,
	linkedHost?: string,
	activePaneId?: string,
) {
	const sessionDataRef = useRef(getSessionData);
	sessionDataRef.current = getSessionData;
	const launcherRef = useRef(launcher);
	launcherRef.current = launcher;
	const tools = useMemo(
		() =>
			createToolPanels({
				key: linkedHost
					? linkedToolKey(linkedHost, workspaceId)
					: localToolKey(host, workspaceId),
				storage: window.localStorage,
				onLayoutSaved: linkedHost
					? scheduleLinkedViewFlush
					: notifyPreviewLayout,
				createTerminal: () => launcherRef.current.create(),
				getSessionData: () => sessionDataRef.current?.() ?? {},
				openSideSession: linkedHost
					? (data, place) =>
							placeDesktopSideSession(
								linkedHost,
								workspaceId,
								data.provider ?? "claude",
								place,
							)
					: undefined,
			}),
		[host, workspaceId, linkedHost],
	);
	useEffect(() => tools.connect(), [tools]);
	const catalog = useDeviceLinks((s) =>
		linkedHost && s.catalog?.machineId === linkedHost ? s.catalog : null,
	);
	useEffect(() => {
		if (!linkedHost || !catalog) return;
		for (const ref of catalog.sessions) {
			if (ref.workspaceId === workspaceId) {
				syncLinkedPreviewTitles(tools, linkedHost, ref);
				applyLinkedTitle(
					tools.store,
					linkedPaneId(linkedHost, workspaceId, ref.key),
					ref,
				);
			}
		}
	}, [catalog, linkedHost, tools, workspaceId]);
	const seen = useRef(new Map<string, string>());
	useEffect(() => {
		if (!linkedHost || !catalog?.supportsPreviews || !activePaneId) return;
		const ref = catalog.sessions.find(
			(s) =>
				s.workspaceId === workspaceId &&
				linkedPaneId(linkedHost, workspaceId, s.key) === activePaneId,
		);
		if (!ref) return;
		const preview = activePreview(ref, seen.current);
		if (preview) showLinkedPreview(tools, linkedHost, ref, preview);
	}, [tools, linkedHost, catalog, activePaneId, workspaceId]);
	useEffect(() => {
		if (linkedHost) return;
		return connectBrowserPanel(workspaceId, host, tools);
	}, [host, linkedHost, tools, workspaceId]);
	return tools;
}
