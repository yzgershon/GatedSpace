import { toast } from "@superset/ui/sonner";
import type { SessionRef } from "shared/linked-devices";
import { create } from "zustand";
import { type DesktopWorkspace, desktopSessionTarget } from "./rename";
import { useDeviceLinks } from "./store";

type Target = { name: string; computer: string } & (
	| { kind: "session"; paneId: string; ref: SessionRef }
	| { kind: "workspace" | "project"; workspace: DesktopWorkspace }
);
export const useDesktopRename = create<Target | null>(() => null);
export function requestWorkspaceRename(
	workspace: DesktopWorkspace,
	name: string,
	project = workspace.type === "main",
) {
	if (!workspace.linkedComputer) return;
	useDesktopRename.setState(
		{
			workspace,
			kind: project ? "project" : "workspace",
			name,
			computer: workspace.linkedComputer,
		},
		true,
	);
}
export function requestSessionRename(paneId: string) {
	const state = useDeviceLinks.getState();
	try {
		const { ref } = desktopSessionTarget(state, paneId);
		useDesktopRename.setState(
			{
				kind: "session",
				paneId,
				name: ref.title,
				computer: state.desktop?.name ?? "desktop",
				ref,
			},
			true,
		);
	} catch (error) {
		toast.error(
			error instanceof Error
				? error.message
				: "Could not open the desktop session.",
		);
	}
}
