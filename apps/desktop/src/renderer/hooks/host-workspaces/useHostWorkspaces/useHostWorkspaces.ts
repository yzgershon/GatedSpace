import { getEventBus } from "@superset/workspace-client";
import { useLiveQuery } from "@tanstack/react-db";
import { useQueries, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { useRelayUrl } from "renderer/hooks/useRelayUrl";
import { getHostServiceWsToken } from "renderer/lib/host-service-auth";
import { getHostServiceClientByUrl } from "renderer/lib/host-service-client";
import {
	useDeviceLinks,
	watchDeviceLinks,
} from "renderer/lib/linked-devices/store";
import { linkedWorkspaceHint } from "renderer/lib/linked-devices/workspaces";
import { LOCAL_ORG_ID } from "renderer/lib/local-mode";
import { useCollections } from "renderer/routes/_authenticated/providers/CollectionsProvider";
import { useLocalHostService } from "renderer/routes/_authenticated/providers/LocalHostServiceProvider";
import {
	applyWorkspaceChangedEvent,
	deriveHostWorkspacesQueryTargets,
	getHostWorkspacesQueryKey,
	type HostWorkspaceItem,
	type HostWorkspaceRow,
	hostSnapshotKey,
	isHostWorkspacesReady,
	loadHostWorkspacesSnapshot,
	mergeHostWorkspaces,
	saveHostWorkspacesSnapshot,
} from "./useHostWorkspaces.utils";

export type { HostWorkspaceItem } from "./useHostWorkspaces.utils";

const WORKSPACES_FALLBACK_REFETCH_INTERVAL_MS = 30_000;

export interface HostWorkspacesCacheOps {
	/** Resolve the URL to reach the host owning `hostId` (null = unreachable). */
	resolveHostUrl: (hostId: string) => string | null;
	/**
	 * Optimistically upsert a row into a host's cached list. The host's
	 * `workspace:changed` broadcast (or the next refetch) converges the
	 * cache onto the real row.
	 */
	upsertWorkspace: (row: HostWorkspaceRow) => void;
	/** Optimistically drop a row from a host's cached list. */
	removeWorkspace: (hostId: string, workspaceId: string) => void;
	/** Rollback hammer: refetch a host's list after a failed write. */
	invalidateHost: (hostId: string) => void;
}

export interface UseHostWorkspacesResult {
	workspaces: HostWorkspaceItem[];
	/**
	 * True once the local host service has reported in AND every discovered
	 * host answered, failed, or served a snapshot. Gates empty states and
	 * not-found states only — existing rows always render (cache-first rule).
	 * See `isHostWorkspacesReady` for why discovery is half of this.
	 */
	isReady: boolean;
	/** Successful local read, unlike isReady which also includes failed queries. */
	localWorkspacesLoaded: boolean;
	linkHint: ReturnType<typeof linkedWorkspaceHint>;
	cache: HostWorkspacesCacheOps;
}

/**
 * The workspace read path: fan out `workspace.list` to every known host
 * (local direct, remote via relay), merge, live-update from each host's
 * `workspace:changed` events, and persist last-seen lists per host to
 * IndexedDB so remote machines still render offline.
 *
 * Cloud rows from the still-synced Electric collection fill in only for
 * hosts that served nothing (pre-R1 builds, no snapshot) — that fallback
 * disappears in R3.
 *
 * Runs once inside HostWorkspacesProvider; consumers read the shared
 * result via that provider's useHostWorkspaces.
 */
export function useHostWorkspacesSource(): UseHostWorkspacesResult {
	const collections = useCollections();
	const queryClient = useQueryClient();
	const { activeHostUrl, machineId, hostServiceSettled, activeOrganizationId } =
		useLocalHostService();
	const relayUrl = useRelayUrl();
	useEffect(
		() => watchDeviceLinks(activeOrganizationId),
		[activeOrganizationId],
	);
	const linkedId = useDeviceLinks((s) => s.desktop?.machineId);
	const linkCacheId = useDeviceLinks((s) => s.desktop?.cacheId);
	const desktopName = useDeviceLinks((s) => s.desktop?.name);
	const clientName = useDeviceLinks((s) =>
		s.hosting ? s.client?.name : undefined,
	);
	const connected = useDeviceLinks((s) => s.online);
	const linkKnown = useDeviceLinks((s) => s.received);
	// First launch after a forced shutdown may only have the paired host and
	// its last snapshot. Give it a bounded chance before treating the PC as new.
	const [initialWaitOver, setInitialWaitOver] = useState(false);
	useEffect(() => {
		const timer = setTimeout(() => setInitialWaitOver(true), 4500);
		return () => clearTimeout(timer);
	}, []);
	const linkedUrl = useDeviceLinks((s) => s.proxy?.url);
	const linkedOnline = useDeviceLinks(
		(s) => s.online && s.catalog?.workspaceReady !== false,
	);

	const { data: hosts = [] } = useLiveQuery(
		(q) =>
			q.from({ hosts: collections.v2Hosts }).select(({ hosts }) => ({
				organizationId: hosts.organizationId,
				machineId: hosts.machineId,
				isOnline: hosts.isOnline,
			})),
		[collections],
	);

	const { data: cloudRows = [] } = useLiveQuery(
		(q) => q.from({ workspaces: collections.v2Workspaces }),
		[collections],
	);

	const targets = useMemo(() => {
		const rows = deriveHostWorkspacesQueryTargets({
			activeHostUrl,
			hosts: hosts.filter((host) => host.machineId !== linkedId),
			machineId,
			relayUrl,
		});
		if (linkedId && linkCacheId && linkedId !== machineId)
			rows.push({
				machineId: linkedId,
				linkCacheId,
				linkedComputer: desktopName,
				organizationId: LOCAL_ORG_ID,
				hostUrl: linkedUrl ?? null,
				isLocal: false,
			});
		return rows;
	}, [
		activeHostUrl,
		hosts,
		machineId,
		relayUrl,
		linkedId,
		linkedUrl,
		linkCacheId,
		desktopName,
	]);

	// Last-seen snapshots hydrate once per (org, host); live data always wins.
	const [snapshots, setSnapshots] = useState<Map<string, HostWorkspaceRow[]>>(
		() => new Map(),
	);
	useEffect(() => {
		let cancelled = false;
		for (const target of targets) {
			const key = hostSnapshotKey(target);
			if (snapshots.has(key)) continue;
			void loadHostWorkspacesSnapshot(target).then((rows) => {
				if (cancelled || !rows) return;
				setSnapshots((prev) => {
					if (prev.has(key)) return prev;
					const next = new Map(prev);
					next.set(key, rows);
					return next;
				});
			});
		}
		return () => {
			cancelled = true;
		};
	}, [targets, snapshots]);

	const queries = useQueries({
		queries: targets.map((target) => ({
			queryKey: getHostWorkspacesQueryKey(target),
			enabled:
				target.hostUrl !== null &&
				(target.machineId !== linkedId || linkedOnline),
			refetchInterval: WORKSPACES_FALLBACK_REFETCH_INTERVAL_MS,
			// The local host is reachable at 127.0.0.1 even with the machine
			// offline — the default "online" networkMode would pause these
			// queries the moment navigator.onLine goes false, defeating
			// offline-first entirely.
			networkMode: "always" as const,
			// The interval is the healing path for missed workspace:changed
			// events; keep it running while the window is backgrounded
			// (automation/CLI creates land without the app focused).
			refetchIntervalInBackground: true,
			// Bounded retries so an online-per-cloud but tunnel-less relay
			// target settles into isError quickly instead of holding isReady.
			retry: 1,
			queryFn: async (): Promise<HostWorkspaceRow[]> => {
				if (!target.hostUrl) return [];
				const client = getHostServiceClientByUrl(target.hostUrl);
				const result =
					(await client.workspace.list.query()) as HostWorkspaceRow[];
				// A personal desktop can have an organization unknown on this laptop.
				// Keep its workspace IDs and mark them as private, never relay targets.
				const rows =
					target.machineId === linkedId
						? result
								.filter((row) => row.hostId === linkedId)
								.map((row) => ({ ...row, organizationId: LOCAL_ORG_ID }))
						: result;
				if (
					!target.linkCacheId ||
					target.linkCacheId === useDeviceLinks.getState().desktop?.cacheId
				)
					saveHostWorkspacesSnapshot(target, rows);
				return rows;
			},
		})),
	});

	// Live updates: each reachable host's workspace:changed patches its own
	// cached list (and the snapshot) without a refetch.
	useEffect(() => {
		const cleanups: Array<() => void> = [];
		for (const target of targets) {
			if (!target.hostUrl || (target.machineId === linkedId && !linkedOnline))
				continue;
			const hostUrl = target.hostUrl;
			const bus = getEventBus(hostUrl, () => getHostServiceWsToken(hostUrl));
			const removeListener = bus.on(
				"workspace:changed",
				"*",
				(workspaceId, event) => {
					queryClient.setQueryData<HostWorkspaceRow[] | undefined>(
						getHostWorkspacesQueryKey(target),
						(rows) => {
							const next = applyWorkspaceChangedEvent(
								rows,
								event,
								{
									organizationId: target.organizationId,
									machineId: target.machineId,
								},
								workspaceId,
							);
							if (next && next !== rows) {
								saveHostWorkspacesSnapshot(target, next);
							}
							return next;
						},
					);
				},
			);
			const releaseBus = bus.retain();
			cleanups.push(() => {
				removeListener();
				releaseBus();
			});
		}
		return () => {
			for (const cleanup of cleanups) cleanup();
		};
	}, [targets, queryClient, linkedId, linkedOnline]);

	const workspaces = useMemo(
		() =>
			mergeHostWorkspaces({
				hostResults: targets.map((target, index) => {
					const query = queries[index];
					const live = query?.data;
					return {
						target,
						rows: live ?? snapshots.get(hostSnapshotKey(target)),
						reachable:
							live !== undefined &&
							!query?.isError &&
							(target.machineId !== linkedId || linkedOnline),
					};
				}),
				cloudRows,
			}),
		[targets, queries, snapshots, cloudRows, linkedId, linkedOnline],
	);

	// Readiness reflects host discovery + host-query settlement only. The
	// Electric collection is a fallback merge, NOT a gate: an Electric
	// collection can stay !isReady indefinitely on an offline cold start (it
	// serves persisted rows without reaching ready), so gating on cloudReady
	// would hang the empty state forever for a genuinely-empty local host
	// while offline.
	const targetsSettled = queries.every(
		(query, index) =>
			query.isSuccess ||
			query.isError ||
			(targets[index]?.machineId === linkedId && !linkedOnline) ||
			targets[index]?.hostUrl === null ||
			snapshots.has(hostSnapshotKey(targets[index])),
	);
	const linkedListKnown =
		!linkedId ||
		targets.some(
			(target, index) =>
				target.machineId === linkedId &&
				(snapshots.has(hostSnapshotKey(target)) ||
					queries[index]?.isSuccess ||
					queries[index]?.isError),
		);
	const isReady =
		(initialWaitOver || (linkKnown && linkedListKnown)) &&
		isHostWorkspacesReady({
			targetsSettled,
			activeHostUrl,
			hostServiceSettled,
		});

	const cache = useMemo<HostWorkspacesCacheOps>(() => {
		const targetFor = (hostId: string) =>
			targets.find((target) => target.machineId === hostId);
		return {
			resolveHostUrl: (hostId) =>
				hostId === linkedId
					? (linkedUrl ?? null)
					: (targetFor(hostId)?.hostUrl ?? null),
			upsertWorkspace: (row) => {
				const target = targetFor(row.hostId);
				if (!target) return;
				queryClient.setQueryData<HostWorkspaceRow[] | undefined>(
					getHostWorkspacesQueryKey(target),
					(rows) => {
						if (!rows) return [row];
						const exists = rows.some((existing) => existing.id === row.id);
						return exists
							? rows.map((existing) =>
									existing.id === row.id ? { ...existing, ...row } : existing,
								)
							: [...rows, row];
					},
				);
			},
			removeWorkspace: (hostId, workspaceId) => {
				const target = targetFor(hostId);
				if (!target) return;
				queryClient.setQueryData<HostWorkspaceRow[] | undefined>(
					getHostWorkspacesQueryKey(target),
					(rows) => rows?.filter((row) => row.id !== workspaceId),
				);
			},
			invalidateHost: (hostId) => {
				const target = targetFor(hostId);
				if (!target) return;
				void queryClient.invalidateQueries({
					queryKey: getHostWorkspacesQueryKey(target),
				});
			},
		};
	}, [targets, queryClient, linkedId, linkedUrl]);

	const localWorkspacesLoaded = targets.some(
		(target, index) =>
			target.machineId === machineId && queries[index]?.isSuccess,
	);
	const linkedQuery =
		linkedId && linkedId !== machineId
			? queries[targets.findIndex((target) => target.machineId === linkedId)]
			: undefined;
	const linkHint = linkedWorkspaceHint({
		desktop: desktopName,
		client: clientName,
		connected,
		hasRows:
			!!linkedId &&
			workspaces.some(
				(row) =>
					row.hostId === linkedId &&
					row.source === "host" &&
					row.organizationId === LOCAL_ORG_ID,
			),
		status: linkedOnline && linkedUrl ? linkedQuery?.status : undefined,
	});
	return { workspaces, isReady, localWorkspacesLoaded, linkHint, cache };
}
