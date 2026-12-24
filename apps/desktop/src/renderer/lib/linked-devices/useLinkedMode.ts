import { toast } from "@superset/ui/sonner";
import { useRef, useState } from "react";
import { electronTrpcClient } from "renderer/lib/trpc-client";
import { linkedPane } from "shared/linked-devices";
import { modeRequest } from "shared/linked-mode";
import { useDeviceLinks } from "./device-state";

/** Keep the selected radio bound to acknowledged desktop state. No optimistic
 * elevation or retry when the connection drops during a confirmation. */
export function useLinkedMode(
	paneId: string | undefined,
	provider: "codex" | "claude",
) {
	const link = linkedPane(paneId);
	const ref = useDeviceLinks((s) =>
		link && s.catalog?.machineId === link.machineId
			? s.catalog.sessions.find(
					(row) =>
						row.key === link.key &&
						row.workspaceId === link.workspaceId &&
						row.provider === provider,
				)
			: undefined,
	);
	const name = useDeviceLinks((s) =>
		link && s.desktop?.machineId === link.machineId
			? s.desktop.name
			: undefined,
	);
	const online = useDeviceLinks(
		(s) =>
			!!link &&
			s.online &&
			s.catalog?.machineId === link.machineId &&
			s.catalog.workspaceReady,
	);
	const supported = useDeviceLinks(
		(s) => !!link && s.catalog?.supportsSessionModes,
	);
	const [pending, setPending] = useState(false);
	const lock = useRef(false);
	if (!link) return null;
	const mode = provider === "codex" ? ref?.codexMode : ref?.mode;
	const host = name || "the desktop";
	const reason =
		!online || !name
			? `Reconnect to ${host} to change permissions.`
			: !supported
				? `Update GatedSpace on ${host} to change permissions here.`
				: !ref || !mode || ref.status === "dormant"
					? `Resume the session on ${host} first.`
					: ref.status === "working" || ref.status === "attention"
						? "Wait for this turn to finish first."
						: undefined;
	async function change(next: string) {
		if (!link || lock.current || next === mode) return false;
		if (!ref || reason) {
			toast.error(reason ?? "Reopen this desktop session.");
			return false;
		}
		lock.current = true;
		setPending(true);
		try {
			const request = modeRequest.parse({
				provider,
				key: ref.key,
				workspaceId: ref.workspaceId,
				sessionId: ref.sessionId,
				expected: mode,
				mode: next,
			});
			const { applied } =
				await electronTrpcClient.linkedDevices.changeSessionMode.mutate({
					machineId: link.machineId,
					request,
				});
			return applied;
		} catch (error) {
			toast.error("Couldn't change desktop permissions", {
				description:
					error instanceof Error
						? error.message
						: "Check the connection and try again.",
			});
			return false;
		} finally {
			lock.current = false;
			setPending(false);
		}
	}
	return {
		mode,
		change,
		pending,
		disabled: !!reason || pending,
		hint: reason ?? (pending ? `Updating ${host}…` : `This session on ${host}`),
	};
}
