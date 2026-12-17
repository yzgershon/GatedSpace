import { useQuery } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { SessionAccountButton } from "renderer/components/SessionComposerControls/SessionAccountButton";
import {
	getCodexSession,
	subscribeCodexSession,
} from "renderer/lib/codex-session/store";
import { electronTrpcClient } from "renderer/lib/trpc-client";
import { requestAccountSwap } from "renderer/stores/claude-account-swap";
import { linkedPane } from "shared/linked-devices";

export function CodexAccount({
	paneId,
	compact = false,
}: {
	paneId: string;
	compact?: boolean;
}) {
	const state = useSyncExternalStore(
		(fn) => subscribeCodexSession(paneId, fn),
		() => getCodexSession(paneId),
	);
	const profiles = useQuery({
		enabled: !linkedPane(paneId),
		queryKey: ["agent-accounts", "codex"],
		queryFn: () =>
			electronTrpcClient.agentAccounts.list.query({ provider: "codex" }),
		refetchInterval: 30_000,
	});
	const accountId =
		state?.accountId ??
		profiles.data?.sessions.find((session) => session.key === paneId)
			?.accountId ??
		(state?.threadId ? "default" : undefined);
	const profileLabel = profiles.data?.accounts.find(
		(a) => a.id === accountId,
	)?.label;
	const account = useQuery({
		queryKey: ["native-codex-account", paneId, state?.accountId],
		queryFn: () =>
			electronTrpcClient.codexSession.account.query({ key: paneId }),
		staleTime: 60_000,
		retry: false,
		enabled: !compact && !linkedPane(paneId),
	});
	if (linkedPane(paneId)) return null;
	if (compact)
		return (
			<SessionAccountButton
				provider="Codex"
				label={profileLabel}
				onClick={() => requestAccountSwap({ kind: "codex", paneKey: paneId })}
			/>
		);
	return (
		<div className="max-w-64 px-2 py-1 text-xs text-muted-foreground">
			<div>
				{profileLabel && profileLabel !== account.data?.label
					? profileLabel
					: "Codex account"}
			</div>
			<div className="truncate text-foreground" title={account.data?.label}>
				{account.data?.label ||
					(account.data?.signedIn === false
						? "Not signed in · run codex login"
						: "Signed-in CLI account")}
			</div>
			{account.data?.plan && (
				<div className="capitalize">{account.data.plan}</div>
			)}
			<button
				type="button"
				className="mt-2 text-primary hover:underline"
				onClick={() => requestAccountSwap({ kind: "codex", paneKey: paneId })}
			>
				Swap account
			</button>
		</div>
	);
}
