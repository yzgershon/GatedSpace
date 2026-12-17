import { workspaceTrpc } from "@superset/workspace-client";
import { GeminiSession } from "renderer/components/GeminiSession";
import { useWorkspaceHostTarget } from "renderer/hooks/host-service/useWorkspaceHostUrl";
import { linkedPane } from "shared/linked-devices";

export function GeminiSessionPane(props: {
	paneId: string;
	workspaceId: string;
	resumeSessionId?: string;
	cwdOverride?: string;
	isActive: boolean;
	onSessionId: (id: string) => void;
}) {
	const workspace = workspaceTrpc.workspace.get.useQuery(
		{ id: props.workspaceId },
		{ staleTime: 30_000 },
	);
	const host = useWorkspaceHostTarget(props.workspaceId);
	if (
		host.status === "ready" &&
		host.kind === "remote" &&
		linkedPane(props.paneId)?.machineId !== host.hostId
	)
		return (
			<p className="p-8 text-sm text-muted-foreground select-text">
				Native Gemini runs on this machine. Open Gemini in a terminal for this
				remote workspace.
			</p>
		);
	const cwd = props.cwdOverride || workspace.data?.worktreePath;
	if (!cwd || host.status !== "ready")
		return (
			<p className="p-8 text-sm text-muted-foreground">Opening workspace…</p>
		);
	return <GeminiSession {...props} cwd={cwd} />;
}
