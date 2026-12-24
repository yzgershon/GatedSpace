import { Button } from "@superset/ui/button";
import { toast } from "@superset/ui/sonner";
import {
	ArrowRightLeft,
	FolderClock,
	FolderSync,
	LoaderCircle,
	Pause,
	RefreshCw,
} from "lucide-react";
import { useState } from "react";
import { electronTrpcClient } from "renderer/lib/trpc-client";
import type {
	FolderCommand,
	FolderStatus,
	WorkspaceChoice,
} from "shared/linked-continuation";
import { useDeviceLinks } from "./device-state";
import { SyncReview } from "./SyncReview";

const api = electronTrpcClient.linkedDevices;
const labels: Record<FolderStatus["state"], string> = {
	off: "Off",
	comparing: "Comparing",
	review: "Ready to review",
	syncing: "Syncing",
	ready: "Watching for changes",
	paused: "Paused",
	waiting: "Waiting for desktop",
	error: "Needs attention",
};
function Choice({
	local,
	selected,
	onChange,
	disabled,
}: {
	local: WorkspaceChoice[];
	selected: string;
	onChange: (id: string) => void;
	disabled: boolean;
}) {
	return (
		<label className="grid min-w-0 flex-1 basis-44 gap-1.5 text-xs text-muted-foreground">
			Workspace on this computer
			<select
				className="h-9 w-full min-w-0 rounded-md border bg-background px-2 text-sm text-foreground focus-visible:ring-2 focus-visible:ring-ring"
				value={selected}
				disabled={disabled}
				onChange={(e) => onChange(e.target.value)}
			>
				<option value="">Choose a workspace</option>
				{local.map((w) => (
					<option value={w.id} key={w.id}>
						{w.project} / {w.name} · {w.cwd}
					</option>
				))}
			</select>
		</label>
	);
}
function Versions() {
	async function show() {
		try {
			if (!(await api.openSyncVersions.mutate()))
				toast.message("No previous versions on this computer yet.");
		} catch {
			toast.error("Couldn’t open saved versions on this computer.");
		}
	}
	return (
		<Button
			variant="ghost"
			size="sm"
			className="text-muted-foreground text-xs"
			title="Open earlier versions saved on this computer before a file was replaced."
			onClick={show}
		>
			<FolderClock className="size-3.5" />
			Saved versions
		</Button>
	);
}
export function FolderSyncPanel() {
	const { continuation, desktop, client, hosting, catalog, online } =
		useDeviceLinks();
	const [choice, setChoice] = useState("");
	const [review, setReview] = useState(false);
	const [pending, setPending] = useState<FolderCommand["action"]>();
	const [error, setError] = useState("");
	if (!continuation) return null;
	const { workspaces, folders, host } = continuation;
	const other = catalog?.continuation;
	const available = online && other?.available;
	const grant = client ? host?.workspace : other?.workspace;
	const remote = other?.workspaces.find((w) => w.id === grant?.id);
	const selected = choice || folders.localId || "";
	const local = workspaces.find(
		(w) => w.id === (client ? grant?.id : selected),
	);
	const enabled = folders.enabled;
	const report = folders.report;
	const count = report?.scopes.filter((s) => s.selected).length ?? 0;
	const attention =
		report?.scopes.reduce(
			(n, row) => n + (row.selected ? row.conflict + row.missing : 0),
			0,
		) ?? 0;
	const progress = folders.state === "comparing" || folders.state === "syncing";
	const status = client
		? grant
			? "Shared"
			: "Off"
		: folders.state === "ready" && attention
			? "Needs review"
			: labels[folders.state];
	const busy = !!pending || progress;
	async function run(command: FolderCommand) {
		setError("");
		setPending(command.action);
		try {
			await api.folderSync.mutate(command);
			if (command.action === "compare") setReview(true);
			const current = useDeviceLinks.getState().continuation?.folders;
			if (
				(command.action === "enable" || command.action === "resolve") &&
				current?.state === "review" &&
				current.message
			)
				return false;
			return true;
		} catch (e) {
			const message =
				e instanceof Error ? e.message : "Check the link and try again.";
			setError(message);
			return false;
		} finally {
			setPending((previous) =>
				previous === command.action ? undefined : previous,
			);
		}
	}
	return (
		<div className="min-w-0 overflow-hidden rounded-xl border bg-card/50 text-sm">
			<div className="grid gap-3 p-4">
				<div className="flex flex-wrap items-center gap-2">
					<FolderSync className="size-4 shrink-0 text-primary" />
					<h4 className="font-medium">Folder sync</h4>
					<span
						aria-live="polite"
						className="ml-auto inline-flex items-center gap-1.5 text-xs text-muted-foreground"
					>
						{progress && <LoaderCircle className="size-3.5 animate-spin" />}
						{status}
					</span>
				</div>
				{client ? (
					grant ? (
						<div className="flex flex-wrap items-center gap-3">
							<div className="min-w-0 flex-1 basis-44">
								<p className="truncate font-medium" title={local?.cwd}>
									{local?.cwd}
								</p>
								<p className="mt-1 text-xs text-muted-foreground">
									Compare folders and choose what to sync on {client.name}.
									Stopping sharing leaves existing files in place.
								</p>
							</div>
							<Button
								disabled={busy}
								size="sm"
								variant="outline"
								onClick={() => run({ action: "unshare" })}
							>
								Stop sharing
							</Button>
						</div>
					) : (
						<>
							<p className="text-muted-foreground leading-relaxed">
								Let {client.name} compare this workspace and sync selected files
								in both directions. Your laptop will ask you to review the
								comparison first.
							</p>
							<div className="flex min-w-0 flex-wrap items-end gap-2">
								<Choice
									local={workspaces}
									selected={choice}
									disabled={busy}
									onChange={setChoice}
								/>
								<Button
									size="sm"
									variant="outline"
									disabled={!choice || busy || !hosting}
									onClick={() => run({ action: "share", id: choice })}
								>
									Share workspace
								</Button>
							</div>
							{!hosting && (
								<p className="text-xs text-muted-foreground">
									Turn on desktop hosting to share a workspace.
								</p>
							)}
						</>
					)
				) : (
					<>
						{remote && (
							<div className="flex min-w-0 flex-wrap items-center gap-2 text-xs text-muted-foreground">
								<span className="truncate text-foreground" title={local?.cwd}>
									{local?.cwd || "This laptop"}
								</span>
								<ArrowRightLeft className="size-3.5 shrink-0" />
								<span className="truncate">
									{desktop?.name} · {remote.project} / {remote.name}
								</span>
							</div>
						)}
						{!enabled && (
							<p className="text-muted-foreground leading-relaxed">
								{!online
									? "Open GatedSpace on both computers to compare their folders."
									: !other
										? "Update GatedSpace on the desktop to use folder sync."
										: !available
											? "Open a workspace on the desktop first."
											: !grant
												? "On " +
													desktop?.name +
													", open Settings → Account → Linked computers and share a workspace under Folder sync."
												: "Compare without changing files, then choose which items to keep in sync. Deletions and conflicting edits always wait for review."}
							</p>
						)}
						{!enabled && available && grant && (
							<div className="flex min-w-0 flex-wrap items-end gap-2">
								<Choice
									local={workspaces}
									selected={selected}
									disabled={busy}
									onChange={(id) => {
										setChoice(id);
										setReview(false);
									}}
								/>
								<Button
									disabled={!local || busy}
									size="sm"
									variant="outline"
									onClick={() => run({ action: "compare", id: selected })}
								>
									Compare folders
								</Button>
							</div>
						)}
						{progress && (
							<div
								aria-live="polite"
								className="grid gap-2 text-xs text-muted-foreground"
							>
								{folders.state === "syncing" ? (
									<>
										Processed {folders.done.toLocaleString()} of{" "}
										{folders.total.toLocaleString()} files
										<progress
											className="h-1 w-full accent-primary"
											max={folders.total}
											value={folders.done}
										/>
									</>
								) : (
									"Checking both computers. The first comparison can take a few minutes."
								)}
							</div>
						)}
						{enabled && report && !progress && (
							<p className="text-xs text-muted-foreground">
								{count} selected ·{" "}
								{attention
									? `${attention.toLocaleString()} waiting for review · `
									: ""}
								Last checked {new Date(report.time).toLocaleString()}
							</p>
						)}
						{folders.message && !error && (
							<p aria-live="polite" className="text-sm text-muted-foreground">
								{folders.message}
							</p>
						)}
						{((report && selected === folders.localId) || enabled) && (
							<div className="flex flex-wrap gap-2">
								{report && (
									<Button
										size="sm"
										variant="outline"
										disabled={
											busy || !available || grant?.id !== folders.desktopId
										}
										onClick={() => setReview(true)}
									>
										Review files
									</Button>
								)}
								{enabled && (
									<>
										<Button
											size="sm"
											variant="ghost"
											disabled={busy || !available}
											onClick={() => run({ action: "refresh" })}
										>
											<RefreshCw className="size-3.5" />
											Check now
										</Button>
										<Button
											size="sm"
											variant="ghost"
											disabled={pending === "pause"}
											onClick={() => run({ action: "pause" })}
										>
											<Pause className="size-3.5" />
											Pause sync
										</Button>
									</>
								)}
							</div>
						)}
						{review && report && desktop && (
							<SyncReview
								key={report.id}
								report={report}
								enabled={enabled}
								working={busy || !available}
								title={desktop.name}
								run={run}
								error={error || folders.message}
								close={() => setReview(false)}
							/>
						)}
					</>
				)}
				{(error || continuation.error) && (
					<p role="alert" className="select-text text-destructive">
						{error || continuation.error}
					</p>
				)}
			</div>
			<div className="flex flex-wrap items-center justify-between gap-2 border-t px-4 py-2">
				<p className="flex-1 basis-52 text-xs text-muted-foreground">
					Git history, dependencies, build caches and known credentials stay
					local. Use .gatedspaceignore to exclude more files.
				</p>
				<Versions />
			</div>
		</div>
	);
}
