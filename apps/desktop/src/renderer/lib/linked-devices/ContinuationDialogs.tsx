import { Button } from "@superset/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@superset/ui/dialog";
import { toast } from "@superset/ui/sonner";
import { useNavigate } from "@tanstack/react-router";
import {
	ArrowRight,
	Folder,
	Laptop,
	LoaderCircle,
	Monitor,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { electronTrpcClient } from "renderer/lib/trpc-client";
import {
	linkedPane,
	linkedPaneId,
	type SessionRef,
} from "shared/linked-devices";
import {
	type MoveIntent,
	machineName,
	openMoved,
	useMoveIntent,
	useOpenMoved,
} from "./move-actions";
import { openDesktopSession, useDeviceLinks } from "./store";

const api = electronTrpcClient.linkedDevices;

export function ContinuationDialogs() {
	const request = useDeviceLinks((s) => s.catalog?.continuation?.request);
	const machineId = useDeviceLinks((s) => s.desktop?.machineId);
	const opened = useOpenMoved();
	const navigate = useNavigate();
	const intent = useMoveIntent();
	const handled = useRef("");
	useEffect(() => {
		if (
			!request ||
			!machineId ||
			request.until <= Date.now() ||
			request.id === handled.current
		)
			return;
		const ref = useDeviceLinks
			.getState()
			.catalog?.sessions.find((s) => s.key === request.key);
		if (!ref) return;
		handled.current = request.id;
		const key = linkedPaneId(machineId, ref.workspaceId, ref.key);
		toast("Continue on Laptop?", {
			description: request.title,
			duration: Math.min(120000, request.until - Date.now()),
			action: {
				label: "Review",
				onClick: () =>
					useMoveIntent.setState(
						{ title: ref.title, key, target: "laptop" },
						true,
					),
			},
		});
	}, [request, machineId]);
	useEffect(() => {
		if (!opened) return;
		if (opened.target === "laptop" && useDeviceLinks.getState().client) return;
		void navigate({
			to: "/v2-workspace/$workspaceId",
			params: { workspaceId: opened.workspaceId },
		}).catch(() => {
			toast.error("Open the destination workspace from the sidebar.");
			useOpenMoved.setState(null, true);
		});
		const timer = setTimeout(() => {
			if (useOpenMoved.getState() !== opened) return;
			useOpenMoved.setState(null, true);
			toast.message(
				"Your session is saved. Open it from the destination workspace.",
			);
		}, 15000);
		return () => clearTimeout(timer);
	}, [opened, navigate]);
	return intent ? <ContinueDialog key={intent.key} intent={intent} /> : null;
}
function ContinueDialog({ intent }: { intent: MoveIntent }) {
	const state = useDeviceLinks();
	const [source, setSource] = useState<SessionRef | null>();
	const [selected, setSelected] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const request = !!state.client;
	const desktop = intent.target === "desktop";
	const name = machineName(state);
	const label = desktop ? name : "Laptop";
	const Origin = desktop ? Laptop : Monitor;
	const Destination = desktop ? Monitor : Laptop;
	const sync = state.continuation?.folders;
	const from = desktop
		? state.continuation?.workspaces
		: state.catalog?.continuation?.workspaces;
	const to = desktop
		? state.catalog?.continuation?.workspaces
		: state.continuation?.workspaces;
	const original = from?.find((item) => item.id === source?.workspaceId);
	const paired =
		(desktop ? sync?.localId : sync?.desktopId) === source?.workspaceId;
	const pair = paired ? (desktop ? sync?.desktopId : sync?.localId) : undefined;
	const matching = to?.filter(
		(item) =>
			item.project === original?.project && item.name === original?.name,
	);
	const initial =
		to?.find((w) => w.id === pair) ??
		(matching?.length === 1 ? matching[0] : undefined) ??
		(to?.length === 1 ? to[0] : undefined);
	const value = selected || initial?.id || "";
	const pairedSync = sync?.enabled && value === pair;
	const online = request
		? state.hosting && state.clientConnected
		: state.online && !!state.catalog?.continuation?.available;
	const progress = state.continuation?.handoff;
	const reason = !online
		? "Connect both computers and update GatedSpace on each one."
		: source === null
			? "Open the original session and try again."
			: source?.provider === "gemini"
				? "Gemini can stay open through Link. Its native history cannot be imported on another computer."
				: source?.status === "working" || source?.status === "attention"
					? "Finish this turn and answer any requests first."
					: source && source.provider !== "ollama" && !source.sessionId
						? "Start a conversation before moving this pane."
						: "";
	useEffect(() => {
		let current = true;
		api.moveSource
			.query(intent.key)
			.then((ref) => {
				if (current) setSource(ref);
			})
			.catch((err) => {
				if (current) setError(err.message);
			});
		return () => {
			current = false;
		};
	}, [intent.key]);
	function close() {
		if (useMoveIntent.getState() === intent) useMoveIntent.setState(null, true);
	}
	async function submit() {
		if (
			!source ||
			busy ||
			reason ||
			(!request && !to?.some((item) => item.id === value))
		)
			return;
		setBusy(true);
		setError("");
		try {
			if (request) {
				await api.requestLaptop.mutate(intent.key);
				toast.success("Choose a workspace on your laptop to finish.");
			} else {
				const result = await api.continueOn.mutate({
					key: intent.key,
					target: intent.target,
					workspaceId: value,
					expected: {
						provider: source.provider,
						sessionId: source.sessionId,
						workspaceId: source.workspaceId,
					},
				});
				openMoved(result);
				if (desktop && state.desktop) {
					void openDesktopSession(
						state.desktop.machineId,
						value,
						source.provider,
						result.to,
					).catch(() =>
						toast.message(
							"Your history is saved. Choose Resume when the desktop reconnects.",
						),
					);
				}
			}
			close();
		} catch (err) {
			setError(
				err instanceof Error
					? err.message
					: "Check the computer connection and try again.",
			);
		} finally {
			setBusy(false);
		}
	}
	const waiting =
		busy && progress?.key === (linkedPane(intent.key)?.key ?? intent.key);
	return (
		<Dialog
			open
			onOpenChange={(open) => {
				if (!open) close();
			}}
		>
			<DialogContent className="max-w-md gap-4">
				<DialogHeader>
					<DialogTitle>Continue on {label}</DialogTitle>
					<DialogDescription className="truncate">
						{source?.title || intent.title}
					</DialogDescription>
				</DialogHeader>
				<div className="flex items-center justify-between gap-3 rounded-lg border bg-muted/30 px-4 py-3 text-sm">
					<span className="inline-flex min-w-0 items-center gap-2 text-muted-foreground">
						<Origin className="size-4 shrink-0" />
						<span className="truncate">{desktop ? "Laptop" : name}</span>
					</span>
					<ArrowRight className="size-4 shrink-0 text-muted-foreground" />
					<span className="inline-flex min-w-0 items-center gap-2 font-medium">
						<Destination className="size-4 shrink-0 text-primary" />
						<span className="truncate">{label}</span>
					</span>
				</div>
				{!request && (
					<label className="grid min-w-0 gap-2 text-sm">
						<span className="flex items-center gap-2">
							<Folder className="size-4 text-muted-foreground" />
							Destination workspace
						</span>
						<select
							className="h-9 w-full min-w-0 rounded-md border bg-background px-2 text-sm outline-none focus:ring-2 focus:ring-ring"
							value={value}
							disabled={busy || !online}
							onChange={(e) => setSelected(e.target.value)}
						>
							<option value="">Choose a workspace</option>
							{to?.map((w) => (
								<option key={w.id} value={w.id}>
									{w.project} / {w.name}
								</option>
							))}
						</select>
					</label>
				)}
				<div className="grid gap-2 text-muted-foreground text-xs leading-relaxed">
					{request ? (
						<p>
							Review the request on your laptop and choose a destination. The
							session stays here until the laptop verifies its history.
						</p>
					) : (
						<>
							<p>
								This sends the saved conversation, including tool output, to{" "}
								{label}. The original becomes read-only after verification.
								Sign-ins, permissions and unsent drafts stay here.
							</p>
							<p>
								{pairedSync
									? "Only selected folders sync. Check for conflicts before editing on the other computer."
									: "Files stay in their current folders. Check that this workspace has the files you need."}
							</p>
						</>
					)}
				</div>
				{waiting && (
					<div className="grid gap-2 text-xs" aria-live="polite">
						{progress.phase === "transferring" ? (
							<>
								Sending history · {Math.ceil(progress.bytes / 1048576)} of{" "}
								{Math.ceil(progress.total / 1048576)} MiB
								<progress
									className="h-1 w-full accent-primary"
									max={progress.total}
									value={progress.bytes}
								/>
							</>
						) : progress.phase === "opening" ? (
							"Verifying saved messages…"
						) : (
							"Checking the conversation…"
						)}
					</div>
				)}
				{(reason || error) && (
					<p role="alert" className="select-text text-sm text-destructive">
						{error || reason}
					</p>
				)}
				<DialogFooter>
					<Button variant="outline" onClick={close}>
						{busy ? "Hide" : "Cancel"}
					</Button>
					<Button
						disabled={busy || !!reason || !source || (!request && !value)}
						onClick={submit}
					>
						{busy && <LoaderCircle className="size-4 animate-spin" />}
						{request ? "Request on laptop" : `Continue on ${label}`}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
