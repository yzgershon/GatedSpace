import { useLiveQuery } from "@tanstack/react-db";
import { useParams } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { electronTrpcClient } from "renderer/lib/trpc-client";
import { connectBrowserPanel } from "renderer/routes/_authenticated/_dashboard/v2-workspace/$workspaceId/components/WorkspaceToolPanels/agent-browser-bridge";
import { useDashboardSidebarState } from "renderer/routes/_authenticated/hooks/useDashboardSidebarState";
import { useCollections } from "renderer/routes/_authenticated/providers/CollectionsProvider";
import { useHostWorkspaces } from "renderer/routes/_authenticated/providers/HostWorkspacesProvider";
import { useLocalHostService } from "renderer/routes/_authenticated/providers/LocalHostServiceProvider";
import { linkedPaneId, type SessionRef } from "shared/linked-devices";
import { ContinuationDialogs } from "../ContinuationDialogs";
import { useLinkedLaunches } from "../launch";
import {
	appendSessions,
	desktopRefs,
	linkedSidePanes,
	type PaneLayout,
} from "../panes";
import { localToolKey, previewsChanged, withPreviewTabs } from "../previews";
import { scheduleLinkedViewFlush, useDeviceLinks } from "../store";

function titleStamp(ref: SessionRef) {
	return (ref.manualTitle ? "manual:" : "auto:") + ref.title;
}

export function LinkedLayouts() {
	const collections = useCollections();
	const { machineId, activeOrganizationId, activeHostUrl } =
		useLocalHostService();
	const { workspaces } = useHostWorkspaces();
	const { ensureWorkspaceInSidebar } = useDashboardSidebarState();
	const peer = useDeviceLinks((s) => s.desktop?.machineId);
	const { workspaceId } = useParams({ strict: false }) as {
		workspaceId?: string;
	};
	const linkedView =
		peer && workspaces.some((w) => w.id === workspaceId && w.hostId === peer);
	useEffect(() => {
		if (!linkedView || !workspaceId) return;
		// The normal sidebar writes this too, but notification/deep links don't
		// always go through the sidebar. Flush once per view, never per token.
		localStorage.setItem("lastViewedWorkspaceId", workspaceId);
		scheduleLinkedViewFlush();
	}, [linkedView, workspaceId]);
	const hosting = useDeviceLinks((s) => s.hosting);
	const pairedHost = useDeviceLinks((s) => s.hosting && !!s.client);
	const [previewLayouts, setPreviewLayouts] = useState(
		new Map<string, string | null>(),
	);
	const hostedIds =
		pairedHost && activeHostUrl && machineId
			? workspaces
					.filter(
						(w) =>
							w.hostId === machineId &&
							w.organizationId === activeOrganizationId,
					)
					.map((w) => w.id)
					.sort()
					.join(",")
			: "";
	useEffect(() => {
		if (!hostedIds || !activeHostUrl) return;
		const refreshPreviews = () => {
			const panels = new Map<string, string | null>();
			for (const id of hostedIds.split(",")) {
				panels.set(id, localStorage.getItem(localToolKey(activeHostUrl, id)));
			}
			setPreviewLayouts(panels);
		};
		refreshPreviews();
		window.addEventListener(previewsChanged, refreshPreviews);
		const release = hostedIds
			.split(",")
			.map((id) => connectBrowserPanel(id, activeHostUrl));
		return () => {
			window.removeEventListener(previewsChanged, refreshPreviews);
			for (const stop of release) stop();
		};
	}, [hostedIds, activeHostUrl]);
	const pairing = useDeviceLinks((s) => s.desktop?.cacheId ?? s.client?.id);
	const catalog = useDeviceLinks((s) => s.catalog);
	const incoming = useDeviceLinks((s) => s.incoming);
	const imported = useRef(new Map<string, string>());
	const launching = useLinkedLaunches((s) => s.size > 0);
	const published = useRef("");
	const { data: layouts = [], isReady } = useLiveQuery(
		(q) => q.from({ rows: collections.v2WorkspaceLocalState }),
		[collections],
	);

	useEffect(() => {
		if (!isReady || !machineId) return;
		const local = new Set(
			workspaces
				.filter(
					(w) =>
						w.hostId === machineId && w.organizationId === activeOrganizationId,
				)
				.map((w) => w.id),
		);
		if (hosting || peer) {
			const byId = new Map(
				layouts.map((row) => [row.workspaceId, row.paneLayout as PaneLayout]),
			);
			const refs = [...local].flatMap((id) => {
				const main = desktopRefs(id, byId.get(id));
				return pairedHost && activeHostUrl
					? withPreviewTabs(main, id, previewLayouts.get(id) ?? null)
					: main;
			});
			const layout = {
				organizationId: activeHostUrl ? activeOrganizationId : null,
				workspaceIds: [...local],
				sessions: refs,
			};
			const key = JSON.stringify([peer, hosting, pairing, layout]);
			if (key !== published.current) {
				published.current = key;
				void electronTrpcClient.linkedDevices.publish
					.mutate(layout)
					.catch(() => {
						published.current = "";
					});
			}
		} else published.current = "";
		let cancelled = false;
		const sync = async () => {
			await Promise.all([
				collections.v2WorkspaceLocalState.preload(),
				collections.v2SidebarProjects.preload(),
			]);
			if (cancelled) return;
			for (const workspace of workspaces) {
				const remote = !!peer && workspace.hostId === peer;
				if (remote && (launching || useLinkedLaunches.getState().size))
					continue;
				if (!remote && !local.has(workspace.id)) continue;
				const refs = remote ? (catalog?.sessions ?? []) : incoming;
				const rows = collections.v2WorkspaceLocalState;
				const add: SessionRef[] = [];
				let side: Set<string> | undefined;
				for (const ref of refs) {
					if (ref.workspaceId !== workspace.id) continue;
					const id = remote
						? linkedPaneId(workspace.hostId, ref.workspaceId, ref.key)
						: ref.key;
					if (remote && imported.current.has(id)) {
						if (imported.current.get(id) === titleStamp(ref)) continue;
						const visible = rows.get(workspace.id)?.paneLayout as
							| PaneLayout
							| undefined;
						if (!visible?.tabs.some((tab) => !!tab.panes[id])) continue;
					}
					if (remote) {
						side ??= linkedSidePanes(workspace.hostId, workspace.id);
						if (side.has(id)) {
							imported.current.set(id, titleStamp(ref));
							continue;
						}
					}
					add.push(ref);
				}
				if (!remote && !add.length) continue;
				if (!rows.has(workspace.id))
					ensureWorkspaceInSidebar(workspace.id, workspace.projectId);
				if (!add.length) continue;
				const existing = rows.get(workspace.id);
				if (!existing) continue;
				const old = existing.paneLayout as PaneLayout;
				const next = appendSessions(old, add, remote ? peer : undefined);
				if (old !== next)
					rows.update(workspace.id, (draft) => {
						draft.paneLayout = next;
					});
				if (remote)
					for (const ref of add)
						imported.current.set(
							linkedPaneId(workspace.hostId, ref.workspaceId, ref.key),
							titleStamp(ref),
						);
			}
		};
		void sync().catch((err) =>
			console.error("Could not attach linked workspace", err),
		);
		return () => {
			cancelled = true;
		};
	}, [
		catalog,
		pairedHost,
		previewLayouts,
		collections,
		ensureWorkspaceInSidebar,
		hosting,
		incoming,
		isReady,
		layouts,
		machineId,
		pairing,
		peer,
		workspaces,
		launching,
		activeHostUrl,
		activeOrganizationId,
	]);
	return <ContinuationDialogs />;
}
