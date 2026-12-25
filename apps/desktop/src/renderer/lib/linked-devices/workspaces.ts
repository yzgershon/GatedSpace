import type { HostWorkspaceItem } from "renderer/hooks/host-workspaces/useHostWorkspaces";
import { PLATFORM } from "renderer/hotkeys/registry";
import { LOCAL_ORG_ID } from "renderer/lib/local-mode";
import type { useHostProjects } from "renderer/react-query/projects/useHostProjects";

const device = PLATFORM === "mac" ? "Mac" : "PC";

type HostRow = Pick<
	HostWorkspaceItem,
	"hostId" | "source" | "organizationId" | "hostReachable"
>;
type Project = Pick<
	ReturnType<typeof useHostProjects>[number],
	"hostUrl" | "id" | "name" | "repoName" | "repoPath"
>;

// Private pairs have no cloud host, membership or project rows. Never grant
// a cloud fallback the identity of a direct host, even for a matching ID.
export function directWorkspaceHost(
	row: HostRow,
	localId: string,
	localOnly: boolean,
	desktopId?: string,
	desktopName?: string,
) {
	if (row.source !== "host" || row.organizationId !== LOCAL_ORG_ID) return null;
	if (row.hostId === localId) {
		return localOnly
			? { name: `This ${device}`, isOnline: row.hostReachable, linked: false }
			: null;
	}
	if (!desktopId || row.hostId !== desktopId || !desktopName) return null;
	return { name: desktopName, isOnline: row.hostReachable, linked: true };
}

function folderName(path?: string | null) {
	return path?.split(/[\\/]/).filter(Boolean).at(-1);
}

/** A cached main folder can name its worktrees before project.list returns.
 * A same-named project or matching ID on another PC must stay separate. */
export function directProjectNames(
	rows: readonly Pick<
		HostWorkspaceItem,
		| "hostId"
		| "type"
		| "worktreePath"
		| "projectId"
		| "source"
		| "organizationId"
	>[],
	projects: readonly Project[],
	hostId: string | undefined,
	hostUrl: string | null,
) {
	const names = new Map<string, string>();
	if (!hostId) return names;
	for (const row of rows) {
		if (
			row.hostId !== hostId ||
			row.type !== "main" ||
			row.source !== "host" ||
			row.organizationId !== LOCAL_ORG_ID
		)
			continue;
		const name = folderName(row.worktreePath);
		if (name) names.set(row.projectId, name);
	}
	for (const project of projects) {
		if (!hostUrl || project.hostUrl !== hostUrl) continue;
		const name =
			project.name?.trim() || project.repoName || folderName(project.repoPath);
		if (name) names.set(project.id, name);
	}
	return names;
}

/** Only qualify otherwise indistinguishable projects on separate computers.
 * Keep a single label for a shared project that spans several hosts. */
export function distinguishLinkedProjects<
	T extends {
		projectId: string;
		projectName: string;
		hostId: string;
		hostName: string;
		isLinkedDesktop?: boolean;
	},
>(rows: T[]): T[] {
	if (!rows.some((row) => row.isLinkedDesktop)) return rows;
	const hostsByProject = new Map<string, string | null>();
	const names = new Map<string, { hosts: Set<string>; linked: boolean }>();
	const key = (row: T) => row.projectName.trim().toLowerCase();
	for (const row of rows) {
		const previous = hostsByProject.get(row.projectId);
		hostsByProject.set(
			row.projectId,
			previous === undefined || previous === row.hostId ? row.hostId : null,
		);
		const match = names.get(key(row)) ?? {
			hosts: new Set<string>(),
			linked: false,
		};
		match.hosts.add(row.hostId);
		match.linked ||= !!row.isLinkedDesktop;
		names.set(key(row), match);
	}
	return rows.map((row) => {
		const match = names.get(key(row));
		if (
			!match?.linked ||
			match.hosts.size < 2 ||
			!hostsByProject.get(row.projectId)
		)
			return row;
		return { ...row, projectName: `${row.projectName} · ${row.hostName}` };
	});
}

export function linkedWorkspaceHint({
	desktop,
	client,
	connected,
	hasRows,
	status,
}: {
	desktop?: string;
	client?: string;
	connected: boolean;
	hasRows: boolean;
	status?: "pending" | "error" | "success";
}) {
	if (!desktop) {
		return client
			? {
					label: `On this ${device}`,
					title: "Open a project here",
					body: `Choose Open folder or New project on this ${device}. Your workspaces will appear on ${client} when connected.`,
					browse: false,
				}
			: null;
	}
	const label = connected ? `Connected to ${desktop}` : "Linked desktop";
	if (!connected)
		return {
			label,
			title: `Reconnecting to ${desktop}`,
			body: `Keep ${desktop} awake with GatedSpace and Tailscale running. Your desktop sessions can keep working while you reconnect.`,
			browse: hasRows,
		};
	if (status === "error")
		return {
			label,
			title: "Couldn’t refresh workspaces",
			body: `GatedSpace will retry automatically. Check that a workspace is open on ${desktop}.`,
			browse: hasRows,
		};
	if (hasRows)
		return {
			label,
			title: `Work on ${desktop}`,
			body: `Choose a workspace in the sidebar. Files, terminals and agent sessions run on ${desktop}.`,
			browse: true,
		};
	if (status !== "success")
		return {
			label,
			title: "Loading desktop workspaces…",
			body: `Waiting for GatedSpace on ${desktop} to share its project list.`,
			browse: false,
		};
	return {
		label,
		title: `Open a project on ${desktop}`,
		body: `On ${desktop}, choose Open folder or New project in GatedSpace. Your workspace will appear here automatically.`,
		browse: false,
	};
}
