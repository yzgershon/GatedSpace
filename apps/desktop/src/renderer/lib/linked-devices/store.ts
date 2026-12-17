import { clearLinkedWorkspacesSnapshot } from "renderer/hooks/host-workspaces/useHostWorkspaces/useHostWorkspaces.utils";
import {
	clearSessionActivity,
	publishSessionActivity,
	registerSessionWorkspace,
} from "renderer/stores/session-activity";
import {
	emptyLinkStatus,
	type LinkedStatus,
	linkedPane,
	linkedPaneId,
	type SessionRef,
	sessionRefSchema,
} from "shared/linked-devices";
import { create } from "zustand";
import {
	removeHostServiceSecret,
	setHostServiceSecret,
} from "../host-service-auth";
import { electronTrpcClient } from "../trpc-client";

import { sessionRenameOperation } from "./rename";

const initial = { ...emptyLinkStatus, received: false };
export const useDeviceLinks = create<LinkedStatus & { received: boolean }>(
	() => initial,
);

let viewFlush: ReturnType<typeof setTimeout> | undefined;

/** Chromium can defer a localStorage write until after a laptop closes.
 * Batch linked navigation and panel changes without waiting for pagehide. */
export function scheduleLinkedViewFlush() {
	if (viewFlush !== undefined) return;
	viewFlush = setTimeout(() => {
		viewFlush = undefined;
		if (!useDeviceLinks.getState().desktop) return;
		void electronTrpcClient.linkedDevices.persistView.mutate().catch(() => {});
	}, 250);
}

/** One IPC subscription for the window. Credentials are installed before the
 * host list can issue its first query, and never persisted by the renderer. */
export function watchDeviceLinks(organizationId: string | null) {
	if (!organizationId) {
		useDeviceLinks.setState({ ...initial, received: true }, true);
		return;
	}
	const previous = () => useDeviceLinks.getState().proxy;
	let activity = new Set<string>();
	function updateActivity(next: LinkedStatus) {
		const keys = new Set<string>();
		if (
			next.online &&
			next.desktop &&
			next.catalog?.machineId === next.desktop.machineId
		) {
			for (const ref of next.catalog.sessions) {
				if (!ref.status || ref.status === "dormant") continue;
				const key = linkedPaneId(
					next.desktop.machineId,
					ref.workspaceId,
					ref.key,
				);
				keys.add(key);
				registerSessionWorkspace(key, ref.workspaceId);
				publishSessionActivity(
					key,
					{
						status:
							ref.status === "working"
								? "streaming"
								: ref.status === "completed"
									? "done"
									: ref.status,
						turnKey: ref.turnId,
						usageBlocked: ref.usageBlocked,
					},
					true,
				);
			}
		}
		for (const key of activity) if (!keys.has(key)) clearSessionActivity(key);
		activity = keys;
	}
	const subscription = electronTrpcClient.linkedDevices.watch.subscribe(
		{ organizationId },
		{
			onData(next) {
				const desktop = useDeviceLinks.getState().desktop;
				if (desktop && !next.desktop) clearLinkedWorkspacesSnapshot(desktop);
				const old = previous();
				if (old && old.url !== next.proxy?.url)
					removeHostServiceSecret(old.url);
				if (next.proxy) setHostServiceSecret(next.proxy.url, next.proxy.token);
				useDeviceLinks.setState({ ...next, received: true }, true);
				updateActivity(next);
			},
			onError(error) {
				const proxy = previous();
				if (proxy) removeHostServiceSecret(proxy.url);
				updateActivity(emptyLinkStatus);
				useDeviceLinks.setState(
					{
						...emptyLinkStatus,
						error: error.message,
						received: true,
					},
					true,
				);
			},
		},
	);
	// The power monitor covers wake. A Wi-Fi change while the laptop is
	// already awake should also bypass the disconnected retry interval.
	const reconnect = () => {
		const { desktop, hosting, challenge, connectingTo } =
			useDeviceLinks.getState();
		if ((!desktop && !hosting) || challenge || connectingTo) return;
		void electronTrpcClient.linkedDevices.reconnect.mutate().catch(() => {
			// The main process continues to retry and reports its state via watch.
		});
	};
	window.addEventListener("online", reconnect);
	return () => {
		window.removeEventListener("online", reconnect);
		subscription.unsubscribe();
		updateActivity(emptyLinkStatus);
		const proxy = previous();
		if (proxy) removeHostServiceSecret(proxy.url);
		useDeviceLinks.setState(initial, true);
	};
}

/** The proxy stays bound during reconnects so tabs and file editors keep their
 * identity. Do not ask it for metadata until the desktop can answer. */
export function usePendingDesktopUrl() {
	return useDeviceLinks((state) =>
		state.online && state.catalog?.workspaceReady
			? null
			: (state.proxy?.url ?? null),
	);
}

export function useLinkedHostUrl(hostId?: string | null) {
	return useDeviceLinks((state) =>
		state.desktop && hostId === state.desktop.machineId
			? (state.proxy?.url ?? null)
			: null,
	);
}

export function useLinkedSession(paneId: string) {
	const ref = linkedPane(paneId);
	return useDeviceLinks((state) =>
		ref && state.desktop?.machineId === ref.machineId
			? state.catalog?.sessions.find(
					(s) => s.key === ref.key && s.workspaceId === ref.workspaceId,
				)
			: undefined,
	);
}

export async function openDesktopSession(
	machineId: string,
	workspaceId: string,
	provider: SessionRef["provider"],
	resumeKey?: string,
) {
	const { desktop, online } = useDeviceLinks.getState();
	if (!online || desktop?.machineId !== machineId)
		throw new Error("Connect to the desktop to open a session.");
	const result = await electronTrpcClient.linkedDevices.forward.mutate({
		machineId,
		requestId: crypto.randomUUID(),
		path: "linkedSession.open",
		input: { workspaceId, provider, resumeKey },
	});
	return sessionRefSchema.parse(result);
}

export async function renameDesktopSession(
	paneId: string,
	title: string | null,
	expected?: SessionRef,
) {
	const op = sessionRenameOperation(
		useDeviceLinks.getState(),
		paneId,
		title,
		expected,
	);
	await electronTrpcClient.linkedDevices.forward.mutate(op);
}
