import { createWorkspaceStore, type WorkspaceState } from "@superset/panes";
import type {
	OllamaPaneData,
	PaneViewerData,
	SessionPaneData,
} from "renderer/routes/_authenticated/_dashboard/v2-workspace/$workspaceId/types";
import {
	linkedPaneId,
	type SessionRef,
	sessionRefSchema,
	supportsOllama,
} from "shared/linked-devices";

export type PaneLayout = WorkspaceState<PaneViewerData>;

export function linkedToolKey(machineId: string, workspaceId: string) {
	return `gatedspace:workspace-tools:v1:linked-${machineId}:${workspaceId}`;
}
export function linkedSidePanes(machineId: string, workspaceId: string) {
	const ids = new Set<string>();
	try {
		const saved = JSON.parse(
			localStorage.getItem(linkedToolKey(machineId, workspaceId)) ?? "null",
		);
		for (const tab of saved?.layout?.tabs ?? [])
			for (const key of Object.keys(tab.panes)) ids.add(key);
	} catch {
		// An unreadable side layout falls back to normal workspace tabs.
	}
	return ids;
}

export function desktopRefs(
	workspaceId: string,
	layout?: PaneLayout,
): SessionRef[] {
	const sessions: SessionRef[] = [];
	for (const tab of layout?.tabs ?? []) {
		for (const pane of Object.values(tab.panes)) {
			if (pane.kind !== "session" && pane.kind !== "ollama") continue;
			if (pane.kind === "ollama" && !supportsOllama()) continue;
			const data = pane.data as SessionPaneData;
			// A dormant fork hasn't acquired its own conversation ID yet. Never
			// resume the parent in place of an unlaunched copy.
			if (data.forkSession) continue;
			const provider =
				pane.kind === "ollama" ? "ollama" : (data.provider ?? "claude");
			const slot = sessionRefSchema.safeParse({
				key: pane.id,
				provider,
				workspaceId,
				title: (
					pane.titleOverride ||
					tab.titleOverride ||
					(pane.data as OllamaPaneData).title ||
					{
						codex: "Codex",
						claude: "Claude",
						gemini: "Gemini",
						ollama: "Ollama",
					}[provider]
				).slice(0, 256),
				sessionId: data.resumeSessionId,
			});
			if (slot.success) sessions.push(slot.data);
		}
	}
	return sessions;
}

export function sessionPane(ref: SessionRef, machineId?: string) {
	const id = machineId
		? linkedPaneId(machineId, ref.workspaceId, ref.key)
		: ref.key;
	if (ref.provider === "ollama")
		return {
			id,
			kind: "ollama",
			data: {
				title: ref.title,
				...(machineId ? { linkedTitle: ref.title } : {}),
			} as OllamaPaneData,
		};
	return {
		id,
		kind: "session",
		data: {
			provider: ref.provider,
			resumeSessionId: ref.sessionId,
			...(machineId ? { linkedTitle: ref.title } : { linkedLaunch: true }),
		} as SessionPaneData,
	};
}

/** Keep split groups and local aliases when the agent auto-names a conversation.
 * Explicit desktop edits supersede old single-session aliases on the laptop. */
export function applyLinkedTitle(
	store: ReturnType<typeof createWorkspaceStore<PaneViewerData>>,
	paneId: string,
	ref: SessionRef,
) {
	const existing = store.getState().getPane(paneId);
	if (!existing) return false;
	const { pane, tabId } = existing;
	const data = pane.data as SessionPaneData;
	const tab = store.getState().getTab(tabId);
	let changed = false;
	if (
		tab &&
		Object.keys(tab.panes).length === 1 &&
		tab.titleOverride !== ref.title &&
		(ref.manualTitle || tab.titleOverride === data.linkedTitle)
	) {
		store.getState().setTabTitleOverride({ tabId, titleOverride: ref.title });
		changed = true;
	}
	if (ref.manualTitle && pane.titleOverride) {
		store
			.getState()
			.setPaneTitleOverride({ tabId, paneId, titleOverride: undefined });
		changed = true;
	}
	if (data.linkedTitle !== ref.title) {
		store
			.getState()
			.setPaneData({ paneId, data: { ...data, linkedTitle: ref.title } });
		changed = true;
	}
	return changed;
}

/** Import session ownership only. File tabs, split sizes, drafts, and focus
 * belong to this screen. No database or provider settings are copied. */
export function appendSessions(
	initial: PaneLayout,
	refs: SessionRef[],
	machineId?: string,
): PaneLayout {
	const store = createWorkspaceStore<PaneViewerData>({ initialState: initial });
	let changed = false;
	for (const ref of refs) {
		const pane = sessionPane(ref, machineId);
		const existing = store.getState().getPane(pane.id);
		if (existing) {
			// The provider may assign its ID after the desktop accepted the new
			// tab. Persist that ID even if nobody focuses the desktop overnight.
			const data = existing.pane.data as SessionPaneData;
			if (machineId && applyLinkedTitle(store, pane.id, ref)) changed = true;
			if (
				!machineId &&
				existing.pane.kind === "session" &&
				ref.sessionId &&
				ref.sessionId !== data.resumeSessionId &&
				(data.provider ?? "claude") === ref.provider &&
				!data.forkSession
			) {
				store.getState().setPaneData({
					paneId: pane.id,
					data: {
						...data,
						linkedLaunch: true,
						resumeSessionId: ref.sessionId,
					},
				});
				changed = true;
			}
			continue;
		}
		// Leave native titles free to follow the provider's automatic naming.
		store.getState().addTab({
			panes: [pane],
			...(machineId || ref.title.toLowerCase() !== ref.provider
				? { titleOverride: ref.title }
				: {}),
		});
		changed = true;
	}
	if (!changed) return initial;
	const { version, tabs } = store.getState();
	return {
		version,
		tabs,
		activeTabId: initial.activeTabId ?? tabs[0]?.id ?? null,
	};
}
