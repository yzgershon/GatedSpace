import { eq } from "@tanstack/db";
import { useLiveQuery } from "@tanstack/react-db";
import {
	createFileRoute,
	Outlet,
	useRouterState,
} from "@tanstack/react-router";
import { useEffect, useMemo } from "react";
import { useV2UserPreferences } from "renderer/hooks/useV2UserPreferences";
import { electronTrpc } from "renderer/lib/electron-trpc";
import { useDashboardSidebarState } from "renderer/routes/_authenticated/hooks/useDashboardSidebarState";
import { useCollections } from "renderer/routes/_authenticated/providers/CollectionsProvider";
import { useHostWorkspaces } from "renderer/routes/_authenticated/providers/HostWorkspacesProvider";
import { useWorkspaceTransactionsStore } from "renderer/stores/workspace-creates";
import { WorkspaceCreateErrorState } from "./components/WorkspaceCreateErrorState";
import { WorkspaceCreatingState } from "./components/WorkspaceCreatingState";
import { WorkspaceHostIncompatibleState } from "./components/WorkspaceHostIncompatibleState";
import { WorkspaceLoadingState } from "./components/WorkspaceLoadingState";
import { WorkspaceNotFoundState } from "./components/WorkspaceNotFoundState";
import { useRemoteHostStatus } from "./hooks/useRemoteHostStatus";
import { WorkspaceProvider } from "./providers/WorkspaceProvider";

export const Route = createFileRoute("/_authenticated/_dashboard/v2-workspace")(
	{
		component: V2WorkspaceLayout,
	},
);

function V2WorkspaceLayout() {
	// Keep the provider aligned with the mounted outlet. When switching
	// from Settings or following a handoff the pending URL can already
	// point elsewhere while the previous workspace is still mounted.
	const workspaceId = useRouterState({
		select: (state) => {
			const page = state.matches.find(
				(m) =>
					m.routeId === "/_authenticated/_dashboard/v2-workspace/$workspaceId/",
			);
			return page && "workspaceId" in page.params
				? page.params.workspaceId
				: null;
		},
	});
	const collections = useCollections();
	const { ensureWorkspaceInSidebar } = useDashboardSidebarState();
	const pendingTransaction = useWorkspaceTransactionsStore((state) =>
		workspaceId ? (state.byWorkspaceId[workspaceId] ?? null) : null,
	);
	// The create transaction clears when the workspaces.create mutation
	// settles — not when the host-served row first arrives, which happens
	// mid-create before agent/terminal panes are seeded.
	const isCreatePending = pendingTransaction?.type === "insert";

	// Listen once for menu actions across workspace switches.
	const { toggleShowPresetsBar } = useV2UserPreferences();
	electronTrpc.menu.subscribe.useSubscription(undefined, {
		onData: (event) => {
			if (event.type === "toggle-presets-bar") {
				toggleShowPresetsBar();
			}
		},
	});

	const { workspaces: hostWorkspaces, isReady } = useHostWorkspaces();
	const workspace = useMemo(
		() =>
			workspaceId != null
				? (hostWorkspaces.find((candidate) => candidate.id === workspaceId) ??
					null)
				: null,
		[hostWorkspaces, workspaceId],
	);
	const { data: failedEntries } = useLiveQuery(
		(q) =>
			q
				.from({ failed: collections.failedWorkspaceCreates })
				.where(({ failed }) => eq(failed.id, workspaceId ?? "")),
		[collections, workspaceId],
	);
	const failedEntry = failedEntries?.[0] ?? null;

	useEffect(() => {
		if (!workspace) return;
		let cancelled = false;
		// On cold start the local collections can still be hydrating. Ensuring
		// membership before they are ready can be overwritten by stored rows.
		void Promise.all([
			collections.v2SidebarProjects.preload(),
			collections.v2WorkspaceLocalState.preload(),
		])
			.then(() => {
				if (!cancelled)
					ensureWorkspaceInSidebar(workspace.id, workspace.projectId);
			})
			.catch((error) =>
				console.error("Failed to restore workspace sidebar membership", error),
			);
		return () => {
			cancelled = true;
		};
	}, [collections, ensureWorkspaceInSidebar, workspace]);

	const hostStatus = useRemoteHostStatus(workspace);

	// The index chooses the last workspace or the first-run setup screen. It
	// must mount before a workspace ID exists, otherwise launch loads forever.
	if (!workspaceId) return <Outlet />;

	// Not yet known to be missing — `isReady` now waits for the local host
	// service to actually report, so this covers the whole cold-start window
	// instead of ending a second early and falling through to "not found".
	if (!workspace && !isReady) {
		return <WorkspaceLoadingState />;
	}

	if (!workspace) {
		if (failedEntry) {
			return <WorkspaceCreateErrorState entry={failedEntry} />;
		}
		return <WorkspaceNotFoundState workspaceId={workspaceId} />;
	}

	if (isCreatePending) {
		return (
			<WorkspaceCreatingState
				name={workspace.name}
				branch={workspace.branch}
				startedAt={new Date(workspace.createdAt).getTime()}
			/>
		);
	}

	if (hostStatus.status === "incompatible") {
		return (
			<WorkspaceHostIncompatibleState
				hostName={hostStatus.hostName}
				hostVersion={hostStatus.hostVersion}
				minVersion={hostStatus.minVersion}
			/>
		);
	}
	if (hostStatus.status === "loading") {
		return <WorkspaceLoadingState />;
	}

	return (
		<WorkspaceProvider workspace={workspace}>
			<Outlet />
		</WorkspaceProvider>
	);
}
