import { useCallback, useSyncExternalStore } from "react";
import { usePresetIcon } from "renderer/assets/app-icons/preset-icons";
import {
	geminiTitle,
	subscribeGeminiTitle,
} from "renderer/components/GeminiSession/pane-state";
import { useSessionPaneStatuses } from "renderer/hooks/useSessionPaneStatuses";
import {
	getCodexSession,
	subscribeCodexSession,
} from "renderer/lib/codex-session/store";
import { useDeviceLinks } from "renderer/lib/linked-devices/store";
import {
	getSessionTitle,
	isSessionRateLimited,
	subscribeSession,
} from "renderer/routes/_authenticated/_dashboard/v2-workspace/$workspaceId/hooks/usePaneRegistry/components/ClaudeSessionPane/sessionStore";
import { useFocusPaneIntent } from "renderer/stores/focus-pane-intent";
import { getSessionActivity } from "renderer/stores/session-activity";
import {
	getWorkspaceGroups,
	getWorkspaceGroupsVersion,
	subscribeWorkspaceGroups,
} from "renderer/stores/workspace-groups";
import { useWorkspaceRecency } from "renderer/stores/workspace-recency";
import { linkedPane } from "shared/linked-devices";
import type { PaneStatus } from "shared/tabs-types";
import { CompactSessionRows } from "./CompactSessionRows";

const STATUS_LABELS: Record<PaneStatus | "offline", string> = {
	offline: "Waiting for desktop",
	idle: "Idle",
	working: "Working",
	permission: "Needs your reply",
	review: "Complete",
	error: "Needs attention",
};

export function CompactWorkspaceSessions({
	workspaceId,
}: {
	workspaceId: string;
}) {
	useSyncExternalStore(subscribeWorkspaceGroups, getWorkspaceGroupsVersion);
	const groups = getWorkspaceGroups(workspaceId);
	const connectedDesktop = useDeviceLinks((s) =>
		s.online && s.catalog?.workspaceReady ? s.desktop?.machineId : null,
	);
	const statuses = useSessionPaneStatuses(
		groups.flatMap((group) => group.sessions.map((session) => session.paneId)),
	);
	const sessions = groups.flatMap((group) => group.sessions);
	const metadata = JSON.parse(
		useSyncExternalStore(
			useCallback(
				(notify) => {
					const unsubscribe = groups.flatMap((group) =>
						group.sessions.flatMap((session) => {
							if (session.provider === "ollama") return [];
							const subscribe =
								session.provider === "gemini"
									? subscribeGeminiTitle
									: session.provider === "codex"
										? subscribeCodexSession
										: subscribeSession;
							return [subscribe(session.paneId, notify)];
						}),
					);
					return () => {
						for (const off of unsubscribe) off();
					};
				},
				[groups],
			),
			useCallback(
				() =>
					JSON.stringify(
						groups.flatMap((group) =>
							group.sessions.map((session) => ({
								title:
									session.title ||
									(session.provider === "codex"
										? getCodexSession(session.paneId)?.title
										: session.provider === "gemini"
											? geminiTitle(session.paneId)
											: session.provider === "claude"
												? getSessionTitle(session.paneId)
												: undefined) ||
									"",
								limited:
									session.provider === "claude" &&
									isSessionRateLimited(session.paneId),
							})),
						),
					),
				[groups],
			),
		),
	) as { title: string; limited: boolean }[];
	const metadataById = new Map(
		sessions.map((session, index) => [session.paneId, metadata[index]]),
	);
	const codexIcon = usePresetIcon("codex");
	const claudeIcon = usePresetIcon("claude");
	const requestFocus = useFocusPaneIntent((state) => state.request);
	return (
		<CompactSessionRows
			groups={groups.map((group) => ({
				...group,
				sessions: group.sessions.map((session, index) => {
					const live = metadataById.get(session.paneId);
					const limited =
						getSessionActivity(session.paneId)?.usageBlocked || live?.limited;
					const link = linkedPane(session.paneId);
					const offline = link && link.machineId !== connectedDesktop;
					const status = offline
						? "offline"
						: limited
							? "error"
							: (statuses.get(session.paneId) ?? "idle");
					return {
						id: session.paneId,
						provider: session.provider,
						title:
							live?.title ||
							(group.sessions.length === 1
								? group.title
								: `${session.provider[0]?.toUpperCase()}${session.provider.slice(1)} ${index + 1}`),
						icon: session.provider === "codex" ? codexIcon : claudeIcon,
						status,
						statusLabel:
							!offline && limited
								? "Usage limit reached"
								: STATUS_LABELS[status],
					};
				}),
			}))}
			onSelect={(paneId) => {
				useWorkspaceRecency.getState().markOpened(workspaceId);
				requestFocus(paneId);
			}}
		/>
	);
}
