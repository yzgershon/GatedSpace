import type { WorkspaceStore } from "@superset/panes";
import { workspaceTrpc } from "@superset/workspace-client";
import { useCallback, useEffect, useMemo, useState } from "react";
import { electronTrpcClient } from "renderer/lib/trpc-client";
import { useWorkspace } from "renderer/routes/_authenticated/_dashboard/v2-workspace/providers/WorkspaceProvider";
import {
	toAbsoluteWorkspacePath,
	toRelativeWorkspacePath,
} from "shared/absolute-paths";
import { useStore } from "zustand";
import type { StoreApi } from "zustand/vanilla";
import type { FilePaneData, PaneViewerData } from "../../types";
import {
	type RecentFile,
	useRecentlyViewedFiles,
} from "../useRecentlyViewedFiles";

interface PendingReveal {
	path: string;
	isDirectory: boolean;
}

export function useWorkspaceFileNavigation({
	store,
	onRevealTools,
	openInToolPanel,
}: {
	store: StoreApi<WorkspaceStore<PaneViewerData>>;
	onRevealTools: () => void;
	openInToolPanel?: (data: FilePaneData, newTab?: boolean) => void;
}): {
	openFilePane: (filePath: string, openInNewTab?: boolean) => void;
	openFilePaneFromTreeClick: (filePath: string, openInNewTab?: boolean) => void;
	revealPath: (
		path: string,
		options?: {
			isDirectory?: boolean;
		},
	) => void;
	selectedFilePath: string | undefined;
	pendingReveal: PendingReveal | null;
	recentFiles: RecentFile[];
	openFilePaths: Set<string>;
} {
	const { workspace, isLocal, hostReady } = useWorkspace();
	const workspaceQuery = workspaceTrpc.workspace.get.useQuery(
		{ id: workspace.id },
		{ enabled: hostReady },
	);
	const worktreePath = workspaceQuery.data?.worktreePath ?? "";

	const { recentFiles, recordView } = useRecentlyViewedFiles(workspace.id);

	const activeFilePanePath = useStore(store, (state) => {
		const tab = state.tabs.find(
			(candidate) => candidate.id === state.activeTabId,
		);
		if (!tab?.activePaneId) return undefined;
		const pane = tab.panes[tab.activePaneId];
		if (pane?.kind === "file") return (pane.data as FilePaneData).filePath;
		return undefined;
	});

	const [selectedFilePath, setSelectedFilePath] = useState<string | undefined>(
		activeFilePanePath,
	);
	// Every reveal request is a fresh object, so the FilesTab effect keyed on
	// `pendingReveal` re-runs even when the path is the same (for example, the
	// user collapsed a folder and re-requested it from the terminal).
	const [pendingReveal, setPendingReveal] = useState<PendingReveal | null>(
		null,
	);

	useEffect(() => {
		if (activeFilePanePath !== undefined) {
			setSelectedFilePath(activeFilePanePath);
			setPendingReveal({ path: activeFilePanePath, isDirectory: false });
		}
	}, [activeFilePanePath]);

	const openFilePathsKey = useStore(store, (state) =>
		state.tabs
			.flatMap((tab) =>
				Object.values(tab.panes)
					.filter((pane) => pane.kind === "file")
					.map((pane) => (pane.data as FilePaneData).filePath),
			)
			.join("\u0000"),
	);
	const openFilePaths = useMemo(
		() => new Set(openFilePathsKey ? openFilePathsKey.split("\u0000") : []),
		[openFilePathsKey],
	);

	const openFilePane = useCallback(
		(filePath: string, openInNewTab?: boolean) => {
			const absoluteFilePath = worktreePath
				? toAbsoluteWorkspacePath(worktreePath, filePath)
				: filePath;
			/*
			 * Only local HTML opens in the system browser. A remote path
			 * could identify a completely different file on this computer.
			 *
			 * Everything under `plans/` is a preview built to be LOOKED at, and
			 * clicking one used to drop you into its source — the one view that is
			 * useless for deciding whether a design works. The OS default handler
			 * is used rather than a hardcoded browser path, so this follows
			 * whatever the user has actually set.
			 *
			 * Source is still reachable: the file tree's context menu and any
			 * explicit "open in editor" path are untouched.
			 */
			if (isLocal && /\.html?$/i.test(absoluteFilePath)) {
				void electronTrpcClient.external.openLocalFile
					.mutate(absoluteFilePath)
					.catch(() => {
						// Falling back to a pane beats doing nothing visible at all.
						store.getState().openPane({
							pane: {
								kind: "file",
								data: {
									filePath: absoluteFilePath,
									mode: "editor",
								} as FilePaneData,
							},
						});
					});
				return;
			}
			if (worktreePath) {
				const relativePath = toRelativeWorkspacePath(
					worktreePath,
					absoluteFilePath,
				);
				if (relativePath && relativePath !== ".") {
					recordView({ relativePath, absolutePath: absoluteFilePath });
				}
			}
			if (openInToolPanel) {
				openInToolPanel(
					{ filePath: absoluteFilePath, mode: "editor" },
					openInNewTab,
				);
				return;
			}
			const state = store.getState();
			if (openInNewTab) {
				state.addTab({
					panes: [
						{
							kind: "file",
							data: {
								filePath: absoluteFilePath,
								mode: "editor",
							} as FilePaneData,
						},
					],
				});
				return;
			}
			// Focus an existing pane for this file (anywhere in any tab) before
			// opening anything new. The previous pin-on-same-file branch turned
			// re-picks into pin operations — which broke the preview/overwrite
			// flow: once pinned, the next pick couldn't find an unpinned pane
			// to replace and got split into a new pane. Pinning is now
			// explicit only (header click, dirty edit).
			for (const tab of state.tabs) {
				for (const pane of Object.values(tab.panes)) {
					if (
						pane.kind === "file" &&
						(pane.data as FilePaneData).filePath === absoluteFilePath
					) {
						state.setActiveTab(tab.id);
						state.setActivePane({ tabId: tab.id, paneId: pane.id });
						return;
					}
				}
			}
			state.openPane({
				pane: {
					kind: "file",
					data: {
						filePath: absoluteFilePath,
						mode: "editor",
					} as FilePaneData,
				},
			});
		},
		[store, worktreePath, recordView, openInToolPanel, isLocal],
	);

	// User-facing file opens from the workspace sidebar layer the VS-Code-style
	// "click an already-active row to pin it" pattern on top of openFilePane.
	const openFilePaneFromTreeClick = useCallback(
		(filePath: string, openInNewTab?: boolean) => {
			if (openInToolPanel) {
				openFilePane(filePath, openInNewTab);
				return;
			}
			if (openInNewTab) {
				openFilePane(filePath, true);
				return;
			}
			const absoluteFilePath = worktreePath
				? toAbsoluteWorkspacePath(worktreePath, filePath)
				: filePath;
			const state = store.getState();
			const active = state.getActivePane();
			if (
				active?.pane.kind === "file" &&
				(active.pane.data as FilePaneData).filePath === absoluteFilePath
			) {
				state.setPanePinned({ paneId: active.pane.id, pinned: true });
				return;
			}
			openFilePane(filePath);
		},
		[openFilePane, store, worktreePath, openInToolPanel],
	);

	const revealPath = useCallback(
		(path: string, options?: { isDirectory?: boolean }) => {
			onRevealTools();
			setSelectedFilePath(path);
			setPendingReveal({ path, isDirectory: options?.isDirectory === true });
		},
		[onRevealTools],
	);

	return {
		openFilePane,
		openFilePaneFromTreeClick,
		revealPath,
		selectedFilePath,
		pendingReveal,
		recentFiles,
		openFilePaths,
	};
}
