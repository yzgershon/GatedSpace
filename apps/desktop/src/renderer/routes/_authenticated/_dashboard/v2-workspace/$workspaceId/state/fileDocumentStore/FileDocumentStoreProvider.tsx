import { type ReactNode, useEffect, useRef } from "react";
import { useWorkspaceEvent } from "renderer/hooks/host-service/useWorkspaceEvent";
import { useWorkspace } from "renderer/routes/_authenticated/_dashboard/v2-workspace/providers/WorkspaceProvider";
import {
	dispatchFsEvent,
	refreshWorkspaceDocuments,
} from "./fileDocumentStore";

export function FileDocumentStoreProvider({
	children,
}: {
	children: ReactNode;
}) {
	const { workspace, hostReady } = useWorkspace();
	const paused = useRef(false);
	useWorkspaceEvent(
		"fs:events",
		workspace.id,
		(event) => {
			dispatchFsEvent(workspace.id, event);
		},
		hostReady,
	);
	useEffect(() => {
		if (hostReady && paused.current) refreshWorkspaceDocuments(workspace.id);
		paused.current = !hostReady;
	}, [hostReady, workspace.id]);

	return <>{children}</>;
}
