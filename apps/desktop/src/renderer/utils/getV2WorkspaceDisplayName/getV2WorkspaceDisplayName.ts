interface V2WorkspaceNameSource {
	type: "main" | "worktree";
	linkedComputer?: string;
	name: string;
	branch: string;
}

/**
 * Main workspaces are the repo checkout itself — their stored name tracks the
 * checked-out branch. Identify the computer that owns a paired checkout
 * even while it is offline.
 */
export function getV2WorkspaceDisplayName(
	workspace: V2WorkspaceNameSource,
): string {
	if (workspace.type === "main") return workspace.linkedComputer || "local";
	return workspace.name || workspace.branch;
}
