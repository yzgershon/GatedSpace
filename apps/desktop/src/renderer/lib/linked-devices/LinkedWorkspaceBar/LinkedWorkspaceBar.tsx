import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@superset/ui/dropdown-menu";
import { toast } from "@superset/ui/sonner";
import {
	ChevronDown,
	Globe,
	Monitor,
	PanelsTopLeft,
	Pencil,
	RefreshCw,
	WifiOff,
} from "lucide-react";
import { createPortal } from "react-dom";
import { SiOllama } from "react-icons/si";
import { electronTrpcClient } from "renderer/lib/trpc-client";
import { SessionPaneIcon } from "renderer/routes/_authenticated/_dashboard/v2-workspace/$workspaceId/hooks/usePaneRegistry/components/ClaudeSessionPane/SessionPaneIcon";
import { useSlotElement } from "renderer/routes/_authenticated/_dashboard/v2-workspace/$workspaceId/hooks/useSlotElement";
import {
	linkedPaneId,
	type PreviewTab,
	type SessionRef,
	supportsOllama,
} from "shared/linked-devices";
import { requestSessionRename } from "../rename-actions";
import { useDeviceLinks } from "../store";
import "./linked-workspace-bar.css";

const providers = {
	claude: "Claude",
	codex: "Codex",
	gemini: "Gemini",
	ollama: "Ollama",
} as const;

function AgentIcon({ provider }: { provider: SessionRef["provider"] }) {
	return (
		<span aria-hidden className="grid size-4 shrink-0 place-items-center">
			{provider === "ollama" ? (
				<SiOllama className="size-4" />
			) : (
				<SessionPaneIcon agentId={provider} />
			)}
		</span>
	);
}

export function LinkedWorkspaceBar({
	workspaceId,
	open,
	onOpenChange,
	onSelect,
	onPreview,
}: {
	workspaceId: string;
	open: boolean;
	onOpenChange: (open: boolean) => void;
	onSelect: (ref: SessionRef | SessionRef["provider"]) => void;
	onPreview?: (ref: SessionRef, preview: PreviewTab) => void;
}) {
	const { desktop, online, catalog, error } = useDeviceLinks();
	const hostSlot = useSlotElement("workspace-topbar-host-slot");
	const sessionsSlot = useSlotElement("workspace-topbar-sessions-slot");
	if (!desktop || !hostSlot || !sessionsSlot) return null;
	const current = catalog?.machineId === desktop.machineId ? catalog : null;
	const sessions =
		current?.sessions.filter((s) => s.workspaceId === workspaceId) ?? [];
	const working = sessions.filter((s) => s.status === "working").length;
	const ready = online && !!current?.workspaceReady;
	const status = !online
		? error
			? "Disconnected"
			: "Reconnecting…"
		: !ready
			? "Waiting for the desktop workspace…"
			: working
				? `${working} working`
				: "Connected";
	const detail = (!online && error) || status;
	const description = `${desktop.name} · ${detail}`;
	return (
		<>
			{createPortal(
				<div
					className="linked-host no-drag flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground"
					title={description}
				>
					<output
						className="flex min-w-0 items-center gap-1.5"
						aria-label={description}
					>
						{online ? (
							<Monitor aria-hidden className="size-3.5 shrink-0 text-success" />
						) : (
							<WifiOff aria-hidden className="size-3.5 shrink-0 text-warning" />
						)}
						<span className="linked-host-name max-w-36 truncate font-medium text-foreground">
							{desktop.name}
						</span>
						<span className="linked-host-state truncate">{status}</span>
					</output>
					{!online && (
						<button
							type="button"
							aria-label={`Retry connection to ${desktop.name}`}
							title={`Retry connection to ${desktop.name}`}
							className="linked-host-retry inline-flex h-8 min-w-8 shrink-0 items-center justify-center gap-1 rounded-md px-2 hover:bg-accent hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring"
							onClick={() =>
								void electronTrpcClient.linkedDevices.reconnect
									.mutate()
									.catch((e) => toast.error(e.message))
							}
						>
							<RefreshCw aria-hidden className="size-3.5" />
							<span>Retry</span>
						</button>
					)}
				</div>,
				hostSlot,
			)}
			{createPortal(
				<DropdownMenu open={open} onOpenChange={onOpenChange}>
					<DropdownMenuTrigger
						aria-label="Desktop sessions"
						aria-description={description}
						title={`Desktop sessions on ${desktop.name}`}
						className="linked-sessions no-drag inline-flex h-8 min-w-8 items-center justify-center gap-1 whitespace-nowrap rounded-md px-2 text-xs text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring data-[state=open]:bg-accent data-[state=open]:text-foreground"
					>
						<PanelsTopLeft
							aria-hidden
							className="linked-sessions-icon size-4 shrink-0"
						/>
						<span>Desktop sessions</span>
						<ChevronDown
							aria-hidden
							className="linked-sessions-chevron size-3 shrink-0"
						/>
					</DropdownMenuTrigger>
					<DropdownMenuContent
						align="start"
						sideOffset={8}
						collisionPadding={8}
						className="max-h-[min(26rem,65vh)] w-72 overflow-y-auto"
					>
						<DropdownMenuLabel
							title={desktop.name}
							className="truncate text-xs text-muted-foreground"
						>
							Start on {desktop.name}
						</DropdownMenuLabel>
						{!ready && (
							<p className="px-2 pb-1 select-text cursor-text text-xs text-muted-foreground wrap-anywhere">
								{detail}
							</p>
						)}
						{(Object.keys(providers) as SessionRef["provider"][])
							.filter(
								(provider) => provider !== "ollama" || supportsOllama(current),
							)
							.map((provider) => (
								<DropdownMenuItem
									key={provider}
									disabled={!ready}
									onSelect={() => onSelect(provider)}
									aria-label={`New ${providers[provider]} session`}
									className="gap-2.5"
								>
									<AgentIcon provider={provider} />
									{providers[provider]}
								</DropdownMenuItem>
							))}
						{onPreview &&
							current?.supportsPreviews &&
							sessions.some((s) => s.previews?.length) && (
								<>
									<DropdownMenuSeparator />
									<DropdownMenuLabel className="text-xs text-muted-foreground">
										Previews on {desktop.name}
									</DropdownMenuLabel>
									{sessions.flatMap(
										(ref) =>
											ref.previews?.map((preview) => (
												<DropdownMenuItem
													key={preview.tabId}
													disabled={!ready}
													className="gap-2.5"
													onSelect={() => onPreview(ref, preview)}
												>
													<Globe className="size-4 shrink-0" aria-hidden />
													<span className="min-w-0">
														<span className="block truncate">
															{preview.title}
														</span>
														<span className="block truncate text-xs text-muted-foreground">
															{ref.title}
														</span>
													</span>
												</DropdownMenuItem>
											)) ?? [],
									)}
								</>
							)}
						{sessions.length > 0 && (
							<>
								<DropdownMenuSeparator />
								<DropdownMenuLabel className="text-xs text-muted-foreground">
									Open sessions
								</DropdownMenuLabel>
							</>
						)}
						{sessions.map((ref) => (
							<div className="flex items-center gap-1" key={ref.key}>
								<DropdownMenuItem
									disabled={!ready}
									onSelect={() => onSelect(ref)}
									className="min-w-0 flex-1 gap-2"
								>
									<AgentIcon provider={ref.provider} />
									<span className="min-w-0 flex-1 truncate">{ref.title}</span>
									<span className="shrink-0 text-xs capitalize text-muted-foreground">
										{!ready
											? "Waiting"
											: ref.status === "dormant"
												? "Resume"
												: ref.status === "attention"
													? "Needs you"
													: ref.status}
									</span>
								</DropdownMenuItem>
								<DropdownMenuItem
									aria-label={`Rename ${ref.title}`}
									title="Rename session"
									disabled={!ready}
									className="justify-center size-7 p-0 text-muted-foreground"
									onSelect={() =>
										requestSessionRename(
											linkedPaneId(desktop.machineId, workspaceId, ref.key),
										)
									}
								>
									<Pencil className="size-3.5" />
								</DropdownMenuItem>
							</div>
						))}
					</DropdownMenuContent>
				</DropdownMenu>,
				sessionsSlot,
			)}
		</>
	);
}
