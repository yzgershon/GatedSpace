import {
	type LinkedStatus,
	linkedPane,
	type SessionRef,
} from "shared/linked-devices";
import { cleanSessionName } from "shared/session-names";

export function connectedDesktop(
	state: LinkedStatus,
	machineId: string,
	requireRename = false,
) {
	if (
		!state.online ||
		state.desktop?.machineId !== machineId ||
		state.catalog?.machineId !== machineId ||
		!state.catalog.workspaceReady ||
		!state.proxy
	)
		throw new Error("Connect to the linked PC and try again.");
	if (requireRename && !state.catalog.supportsRename)
		throw new Error(
			`Update GatedSpace on ${state.desktop.name} to rename from here.`,
		);
	return state.proxy.url;
}

export function desktopSessionTarget(state: LinkedStatus, paneId: string) {
	const link = linkedPane(paneId);
	if (!link) throw new Error("This is not a linked session.");
	connectedDesktop(state, link.machineId, true);
	const ref = state.catalog?.sessions.find(
		(s) => s.key === link.key && s.workspaceId === link.workspaceId,
	);
	if (!ref) throw new Error("Reopen this session on the linked PC first.");
	return { ref, machineId: link.machineId };
}

export function sessionRenameOperation(
	state: LinkedStatus,
	paneId: string,
	title: string | null,
	expected?: SessionRef,
) {
	const {
		ref: { key, workspaceId, provider, sessionId },
		machineId,
	} = desktopSessionTarget(state, paneId);
	if (
		expected &&
		(expected.key !== key ||
			expected.provider !== provider ||
			expected.workspaceId !== workspaceId ||
			expected.sessionId !== sessionId)
	)
		throw new Error(
			"The conversation changed. Reopen the session and try again.",
		);
	return {
		machineId,
		requestId: crypto.randomUUID(),
		path: "linkedSession.rename",
		input: {
			key,
			workspaceId,
			provider,
			sessionId,
			title: title === null ? null : cleanSessionName(title),
		},
	};
}

export interface DesktopWorkspace {
	id: string;
	type: "main" | "worktree";
	projectId: string;
	hostId: string;
	linkedComputer?: string;
}

export function workspaceRenameTarget(
	state: LinkedStatus,
	workspace: DesktopWorkspace,
	rows: readonly DesktopWorkspace[],
	name: string,
	project = workspace.type === "main",
) {
	const url = connectedDesktop(state, workspace.hostId, project);
	const row = rows.find(
		(row) => row.id === workspace.id && row.hostId === workspace.hostId,
	);
	if (
		!row?.linkedComputer ||
		row.projectId !== workspace.projectId ||
		row.type !== workspace.type
	)
		throw new Error("The workspace changed. Reopen it on the linked PC first.");
	if (!name.trim() || name.trim().length > 120)
		throw new Error("Enter a name of up to 120 characters.");
	return project
		? {
				url,
				kind: "project" as const,
				input: { projectId: row.projectId, name: name.trim() },
			}
		: {
				url,
				kind: "workspace" as const,
				input: { id: row.id, name: name.trim() },
			};
}
