import { Popover, PopoverContent, PopoverTrigger } from "@superset/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@superset/ui/tooltip";
import { useQuery } from "@tanstack/react-query";
import { Coins, RefreshCw } from "lucide-react";
import { useState, useSyncExternalStore } from "react";
import { useCodexAccounts } from "renderer/components/ClaudeAccountSwap/useCodexAccounts";
import {
	getCodexSession,
	subscribeCodexSession,
} from "renderer/lib/codex-session/store";
import { useDeviceLinks } from "renderer/lib/linked-devices/device-state";
import { electronTrpcClient } from "renderer/lib/trpc-client";
import { useFocusedSession } from "renderer/stores/focused-session";
import { formatCodexCredits } from "shared/codex-session/controls";
import { linkedPane } from "shared/linked-devices";

export function CodexCreditsButton() {
	const [open, setOpen] = useState(false);
	const key = useFocusedSession(({ session }) =>
		session?.provider === "codex" ? session.paneId : "",
	);
	const linked = linkedPane(key);
	const host = useDeviceLinks((s) =>
		linked && s.desktop?.machineId === linked.machineId ? s.desktop.name : null,
	);
	const online = useDeviceLinks((s) => s.online);
	const offline = !!linked && (!online || !host);
	const pinned = useSyncExternalStore(
		(listener) =>
			open && key ? subscribeCodexSession(key, listener) : () => {},
		() => (open && key ? getCodexSession(key)?.accountId : undefined),
	);
	const accounts = useCodexAccounts(open && !linked && !pinned);
	const id = linked
		? undefined
		: (pinned ??
			accounts.data?.sessions.find((s) => s.key === key)?.accountId ??
			accounts.data?.activeId);
	// Never resolve a desktop pane's profile ID against local credentials. The
	// paired host authorizes the pane key and resolves its own account.
	const balance = useQuery({
		queryKey: ["codex-credits", open && !offline ? { key, pinned, id } : null],
		enabled: open && !offline && !!(linked || id),
		retry: false,
		gcTime: 0,
		staleTime: 0,
		refetchInterval: open ? 60_000 : false,
		queryFn: async () => {
			if (linked) {
				const limits = await electronTrpcClient.codexSession.limits.query({
					key,
				});
				return {
					credits: limits.credits,
					label: host,
					ready: true,
					error: false,
					updatedAt: Date.now(),
				};
			}
			if (!id) throw new Error("Choose a Codex account.");
			const usage = await electronTrpcClient.agentAccounts.codexUsage.query({
				id,
				force: true,
			});
			return {
				credits: usage.limits?.credits,
				label: usage.label,
				ready: usage.ready,
				error: !!usage.error,
				updatedAt: usage.updatedAt,
			};
		},
	});
	const result = balance.data;
	const unavailable =
		balance.isError ||
		(result?.ready && result.error) ||
		(!linked && !pinned && accounts.isError);
	const count = formatCodexCredits(result?.credits);
	const status = offline
		? `Reconnect to ${host || "the desktop"} to check credits.`
		: unavailable
			? "Couldn’t refresh the credit balance."
			: result?.ready === false || (!linked && !id && !accounts.isPending)
				? "Sign in to Codex to check credits."
				: balance.isPending
					? "Checking balance…"
					: !count
						? "No balance reported by Codex."
						: null;
	const label = linked ? host : result?.label;
	return (
		<Popover open={open} onOpenChange={setOpen}>
			<Tooltip>
				<TooltipTrigger asChild>
					<PopoverTrigger asChild>
						<button
							type="button"
							aria-label="Codex credits"
							className="flex size-7 shrink-0 items-center justify-center rounded-[7px] text-muted-foreground transition-colors hover:bg-accent/50 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring data-[state=open]:bg-accent/60 data-[state=open]:text-foreground"
						>
							<Coins
								className="size-4 text-amber-600 dark:text-amber-300"
								aria-hidden
							/>
						</button>
					</PopoverTrigger>
				</TooltipTrigger>
				<TooltipContent side="top">Codex credits</TooltipContent>
			</Tooltip>
			<PopoverContent
				aria-label="Codex credits"
				side="top"
				align="end"
				sideOffset={9}
				collisionPadding={12}
				className="w-60 max-w-[calc(100vw-24px)] rounded-xl p-3.5 shadow-lg"
			>
				<div className="flex items-center justify-between">
					<h3 className="flex items-center gap-2 text-[13px] font-medium">
						<Coins
							aria-hidden
							className="size-4 text-amber-600 dark:text-amber-300"
						/>
						Codex credits
					</h3>
					<button
						type="button"
						className="grid size-6 place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50"
						title="Refresh balance"
						aria-label="Refresh balance"
						disabled={
							offline ||
							balance.isFetching ||
							(!linked && !id && accounts.isFetching)
						}
						onClick={() => {
							if (!linked && !pinned && (!id || accounts.isError))
								void accounts.refetch();
							else void balance.refetch();
						}}
					>
						<RefreshCw
							aria-hidden
							className={
								balance.isFetching
									? "size-3.5 motion-safe:animate-spin"
									: "size-3.5"
							}
						/>
					</button>
				</div>
				<output className="mt-2 block" aria-live="polite">
					{status ? (
						<span className="block select-text text-[13px] text-muted-foreground">
							{status}
						</span>
					) : (
						<span className="flex flex-wrap items-baseline gap-x-1.5">
							<span className="select-text break-all text-2xl font-semibold tabular-nums tracking-tight">
								{count}
							</span>
							{result?.credits?.kind === "balance" && (
								<span className="text-xs text-muted-foreground">remaining</span>
							)}
						</span>
					)}
				</output>
				{label && (
					<div className="mt-3 border-t pt-2.5 text-xs text-muted-foreground">
						<p title={label} className="truncate">
							{label}
						</p>
						{!status && result?.updatedAt && (
							<p className="mt-1 text-[11px]">
								Updated{" "}
								{new Date(result.updatedAt).toLocaleTimeString(undefined, {
									hour: "numeric",
									minute: "2-digit",
								})}
							</p>
						)}
					</div>
				)}
			</PopoverContent>
		</Popover>
	);
}
