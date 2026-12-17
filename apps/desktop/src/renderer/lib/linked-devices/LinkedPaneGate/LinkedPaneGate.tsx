import { Button } from "@superset/ui/button";
import { Monitor } from "lucide-react";
import { type ReactNode, useState } from "react";
import { linkedPane, type SessionRef } from "shared/linked-devices";
import { openDesktopSession, useDeviceLinks, useLinkedSession } from "../store";

/** A saved tab is a reference, never permission to start a new agent. */
export function LinkedPaneGate({
	paneId,
	workspaceId,
	hostId,
	provider,
	children,
}: {
	paneId: string;
	workspaceId: string;
	hostId: string;
	provider: SessionRef["provider"];
	children: ReactNode;
}) {
	const parsed = linkedPane(paneId);
	const session = useLinkedSession(paneId);
	const desktop = useDeviceLinks((s) => s.desktop);
	const online = useDeviceLinks((s) => s.online);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const match =
		!!parsed &&
		parsed.workspaceId === workspaceId &&
		parsed.machineId === hostId &&
		desktop?.machineId === hostId;
	const available = match && session?.provider === provider;
	if (available && session.status !== "dormant") return children;
	const canResume = available && online;
	const name = desktop?.name ?? "the desktop";
	const resume = async () => {
		if (!canResume || busy) return;
		setBusy(true);
		setError("");
		try {
			await openDesktopSession(hostId, workspaceId, provider, session.key);
		} catch (err) {
			setError(
				err instanceof Error
					? err.message
					: "Couldn’t open the desktop session.",
			);
		} finally {
			setBusy(false);
		}
	};
	return (
		<div className="grid h-full w-full min-w-0 flex-1 place-content-center gap-3 px-6 text-center text-sm">
			<Monitor className="mx-auto size-6 text-muted-foreground" />
			<p className="max-w-xs text-muted-foreground">
				{!match
					? "This tab belongs to another computer. Open a desktop session from the toolbar."
					: !online
						? `Waiting for ${name}…`
						: !available
							? `This session is no longer open on ${name}.`
							: `This session is saved on ${name}.`}
			</p>
			{canResume && (
				<Button className="mx-auto" size="sm" disabled={busy} onClick={resume}>
					{busy
						? "Opening…"
						: (session.sessionId ? "Resume on " : "Open on ") + name}
				</Button>
			)}
			{error && (
				<p
					role="alert"
					className="max-w-xs cursor-text select-text text-destructive"
				>
					{error}
				</p>
			)}
		</div>
	);
}
