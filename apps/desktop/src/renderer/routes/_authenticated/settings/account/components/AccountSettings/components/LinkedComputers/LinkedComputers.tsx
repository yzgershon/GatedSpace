import { Button } from "@superset/ui/button";
import { Switch } from "@superset/ui/switch";
import {
	ArrowRight,
	Check,
	Laptop,
	Loader2,
	Monitor,
	RefreshCw,
	ShieldCheck,
	WifiOff,
} from "lucide-react";
import { useEffect, useState } from "react";
import { FolderSyncPanel } from "renderer/lib/linked-devices/FolderSyncPanel";
import { useDeviceLinks } from "renderer/lib/linked-devices/store";
import { electronTrpcClient } from "renderer/lib/trpc-client";
import type { NearbyComputer } from "shared/linked-devices";

function Countdown({ until }: { until: number }) {
	const [now, setNow] = useState(Date.now);
	useEffect(() => {
		const tick = setInterval(() => setNow(Date.now()), 1000);
		return () => clearInterval(tick);
	}, []);
	const seconds = Math.max(0, Math.ceil((until - now) / 1000));
	return (
		<span className="font-mono text-xs tabular-nums text-muted-foreground">
			{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}
		</span>
	);
}

const access =
	"Only link computers you trust. The laptop will be able to read and change files, run terminal commands and use agents with this desktop’s permissions.";

export function LinkedComputers() {
	const api = electronTrpcClient.linkedDevices;
	const status = useDeviceLinks();
	const {
		client,
		desktop,
		challenge,
		connectingTo,
		acceptUntil,
		hosting,
		listening,
		online,
	} = status;
	const [computers, setComputers] = useState<NearbyComputer[] | null>(null);
	const [busy, setBusy] = useState("");
	const [error, setError] = useState("");
	const [removing, setRemoving] = useState<"client" | "desktop" | null>(null);
	async function act(name: string, task: () => Promise<unknown>) {
		if (busy) return;
		setBusy(name);
		setError("");
		try {
			await task();
		} catch (err) {
			setError(
				err instanceof Error
					? err.message
					: "Couldn’t reach the other computer.",
			);
		} finally {
			setBusy("");
		}
	}
	const discover = () =>
		act("discover", async () => {
			setComputers(await api.discover.query());
		});
	const cancel = () => act("cancel", () => api.cancel.mutate());
	const pending = !!(challenge || connectingTo || acceptUntil);
	const hostName = status.self?.name || "this computer";
	return (
		<section
			className="mb-8 space-y-3"
			aria-labelledby="linked-computers-heading"
		>
			<h3 className="text-base font-semibold" id="linked-computers-heading">
				Linked computers
			</h3>
			<div className="overflow-hidden rounded-xl border bg-card/50 text-sm">
				{!desktop && !client && !pending && (
					<div className="flex flex-wrap items-start gap-3 p-4">
						<Monitor
							className="mt-0.5 size-5 shrink-0 text-primary"
							aria-hidden
						/>
						<div className="min-w-0 flex-1 basis-56 space-y-1">
							<p className="font-medium">Work from either computer</p>
							<p className="max-w-xl text-muted-foreground leading-relaxed">
								Run agents on your desktop and open its files and live sessions
								from your laptop. Keep the desktop awake with GatedSpace open.
								Both PCs need Tailscale.
							</p>
						</div>
						<div className="flex flex-wrap items-center gap-2">
							<Button size="sm" disabled={!!busy} onClick={discover}>
								{busy === "discover" ? (
									<Loader2 className="size-4 animate-spin" />
								) : (
									<Laptop className="size-4" />
								)}
								Find a desktop
							</Button>
							<Button
								size="sm"
								variant="outline"
								disabled={!!busy}
								onClick={() =>
									act("allow", async () => {
										setComputers(null);
										await api.allow.mutate();
									})
								}
							>
								Allow pairing
							</Button>
						</div>
					</div>
				)}
				{!desktop && !client && !pending && computers && (
					<div className="space-y-2 border-t p-4">
						<div className="flex items-center justify-between gap-3">
							<p className="text-muted-foreground">
								On your desktop, open Settings → Account and choose Allow
								pairing.
							</p>
							<Button
								size="icon"
								variant="ghost"
								aria-label="Refresh computers"
								disabled={!!busy}
								onClick={discover}
							>
								<RefreshCw className="size-4" />
							</Button>
						</div>
						{computers.length === 0 && (
							<p>No other Windows computers found on Tailscale.</p>
						)}
						{computers.map((pc) => (
							<div key={pc.id} className="flex items-center gap-3">
								<Monitor className="size-4 shrink-0 text-muted-foreground" />
								<span className="min-w-0 flex-1 truncate">{pc.name}</span>
								<Button
									size="sm"
									variant="outline"
									disabled={!pc.online || !!busy}
									onClick={() =>
										act("pair", () => api.pair.mutate({ id: pc.id }))
									}
								>
									{pc.online ? (
										<>
											Pair <ArrowRight className="size-3.5" />
										</>
									) : (
										"Offline"
									)}
								</Button>
							</div>
						))}
					</div>
				)}
				{pending && (
					<div className="space-y-3 p-4">
						<div className="flex flex-wrap items-center gap-2">
							<ShieldCheck className="size-5 text-primary" />
							<span className="min-w-0 flex-1 font-medium break-words">
								{challenge
									? `Pair with ${challenge.computer.name}`
									: connectingTo
										? `Connecting to ${connectingTo.name}`
										: listening
											? "Waiting for your laptop"
											: "Preparing to pair"}
							</span>
							{(challenge?.expiresAt || acceptUntil) && (
								<Countdown until={challenge?.expiresAt ?? acceptUntil ?? 0} />
							)}
						</div>
						{challenge ? (
							<>
								<div className="rounded-lg border border-primary/20 bg-primary/5 p-4 text-center">
									<p className="text-xs text-muted-foreground">
										Check that both screens show this code
									</p>
									<p className="mt-1.5 font-mono text-2xl font-medium tabular-nums tracking-[0.15em]">
										{challenge.code.slice(0, 4)} {challenge.code.slice(4)}
									</p>
								</div>
								<p className="max-w-prose text-muted-foreground">{access}</p>
							</>
						) : (
							<p className="text-muted-foreground">
								{connectingTo
									? "Keep both computers open while they connect."
									: "On the laptop, choose Find a desktop and select " +
										hostName +
										". You’ll check a code here before access is granted."}
							</p>
						)}
						<div className="flex flex-wrap items-center gap-2">
							{challenge &&
								(challenge.confirmed ? (
									<output className="inline-flex items-center gap-2 text-muted-foreground">
										<Check className="size-4" /> Waiting for confirmation on{" "}
										{challenge.computer.name}
									</output>
								) : (
									<Button
										size="sm"
										disabled={!!busy}
										onClick={() =>
											act("confirm", async () => {
												setComputers(null);
												await api.confirm.mutate({ id: challenge.id });
											})
										}
									>
										Codes match ·{" "}
										{challenge.incoming ? "Allow access" : "Connect"}
									</Button>
								))}
							<Button
								size="sm"
								variant="outline"
								disabled={!!busy && busy !== "pair"}
								onClick={
									busy === "pair"
										? () =>
												void api.cancel
													.mutate()
													.catch(() => setError("Couldn’t cancel pairing."))
										: cancel
								}
							>
								Cancel
							</Button>
						</div>
					</div>
				)}
				{desktop && (
					<div className="flex flex-wrap items-center gap-3 p-4">
						{online ? (
							<Monitor className="size-5 text-primary" />
						) : (
							<WifiOff className="size-5 text-muted-foreground" />
						)}
						<div className="min-w-0 flex-1 basis-48">
							<p className="truncate font-medium">{desktop.name}</p>
							<p className="text-muted-foreground">
								{online
									? status.catalog?.workspaceReady
										? `Connected · Projects you open on ${desktop.name} appear in your sidebar.`
										: "Connected · Waiting for the desktop workspace…"
									: "Reconnecting · Desktop sessions can keep running while you’re away."}
							</p>
						</div>
						{!online && (
							<Button
								size="sm"
								variant="outline"
								disabled={!!busy}
								onClick={() => act("retry", () => api.reconnect.mutate())}
							>
								Reconnect
							</Button>
						)}
						<Button
							size="sm"
							variant="ghost"
							disabled={!!busy}
							onClick={() => setRemoving("desktop")}
						>
							Forget
						</Button>
					</div>
				)}
				{client && (
					<div className="flex flex-wrap items-center gap-3 p-4">
						<Laptop className="size-5 text-primary" />
						<div className="min-w-0 flex-1 basis-48">
							<p className="truncate font-medium">{client.name}</p>
							<p className="text-muted-foreground">
								{!hosting
									? "Access paused"
									: !listening
										? "Connecting to Tailscale…"
										: status.clientConnected
											? "Using this desktop"
											: "Allowed to connect to this desktop"}
							</p>
						</div>
						<Button
							size="sm"
							variant="outline"
							disabled={!!busy}
							onClick={() => act("hosting", () => api.host.mutate(!hosting))}
						>
							{hosting ? "Pause access" : "Resume access"}
						</Button>
						<Button
							size="sm"
							variant="ghost"
							disabled={!!busy}
							onClick={() => setRemoving("client")}
						>
							Revoke
						</Button>
					</div>
				)}
				{client && (
					<div className="flex items-center gap-4 border-t px-4 py-3">
						<div className="min-w-0 flex-1">
							<label htmlFor="linked-desktop-awake" className="font-medium">
								Keep this desktop awake while plugged in
							</label>
							<p id="linked-awake-detail" className="text-muted-foreground">
								While access is on, the screen can turn off and your laptop can
								reconnect. Pausing access restores normal sleep.
							</p>
						</div>
						<Switch
							id="linked-desktop-awake"
							aria-describedby="linked-awake-detail"
							checked={status.keepAwake}
							disabled={!!busy}
							onCheckedChange={(enabled) =>
								act("awake", () => api.keepAwake.mutate(enabled))
							}
						/>
					</div>
				)}
				{removing && (
					<div className="flex flex-wrap items-center gap-2 border-t p-4">
						<p className="min-w-0 flex-1 basis-56 text-muted-foreground">
							{removing === "client"
								? "Disconnect this laptop and require a new pairing? Desktop sessions will keep running."
								: "Remove the link on this laptop? Revoke it on the desktop too before pairing again. Desktop files and sessions stay there."}
						</p>
						<Button
							size="sm"
							variant="outline"
							disabled={!!busy}
							onClick={() => setRemoving(null)}
						>
							Cancel
						</Button>
						<Button
							size="sm"
							variant="destructive"
							disabled={!!busy}
							onClick={() =>
								act("remove", async () => {
									if (removing === "client") await api.revoke.mutate();
									else await api.forget.mutate();
									setRemoving(null);
									setComputers(null);
								})
							}
						>
							{removing === "client" ? "Revoke access" : "Forget desktop"}
						</Button>
					</div>
				)}
				{(error || status.error) && (
					<p
						role="alert"
						className="cursor-text select-text border-t px-4 py-3 text-sm text-destructive"
					>
						{error || status.error}
					</p>
				)}
			</div>
			{(desktop || client) && (
				<FolderSyncPanel key={desktop?.cacheId ?? client?.id} />
			)}
		</section>
	);
}
