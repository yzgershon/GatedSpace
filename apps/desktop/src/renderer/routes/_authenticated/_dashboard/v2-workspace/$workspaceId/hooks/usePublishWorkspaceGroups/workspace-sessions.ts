import type { Tab } from "@superset/panes";
import type { WorkspaceSession } from "renderer/stores/workspace-groups";
import { supportsOllama } from "shared/linked-devices";
import type {
	OllamaPaneData,
	PaneViewerData,
	SessionPaneData,
} from "../../types";

/** Resolve session identity from the saved pane, including local model chats. */
export function workspaceSessions(
	tab: Tab<PaneViewerData>,
	paneIds: readonly string[],
): WorkspaceSession[] {
	return paneIds.flatMap((paneId) => {
		const pane = tab.panes[paneId];
		if (pane?.kind !== "session" && pane?.kind !== "ollama") return [];
		if (pane.kind === "ollama" && !supportsOllama()) return [];
		return [
			{
				paneId,
				provider:
					pane.kind === "ollama"
						? ("ollama" as const)
						: ((pane.data as SessionPaneData).provider ?? "claude"),
				title:
					pane.titleOverride?.trim() ||
					(Object.keys(tab.panes).length === 1
						? tab.titleOverride?.trim()
						: undefined) ||
					(pane.data as SessionPaneData | OllamaPaneData).linkedTitle?.trim() ||
					(pane.kind === "ollama"
						? (pane.data as OllamaPaneData).title
						: undefined),
			},
		];
	});
}
