import type { SelectV2Workspace } from "@superset/db/schema";
import { buildHostRoutingKey } from "@superset/shared/host-routing";
import { createContext, type ReactNode, useContext } from "react";
import { useRelayUrl } from "renderer/hooks/useRelayUrl";
import {
	getHostServiceHeaders,
	getHostServiceWsToken,
} from "renderer/lib/host-service-auth";
import {
	useLinkedHostUrl,
	usePendingDesktopUrl,
} from "renderer/lib/linked-devices/store";
import { LOCAL_ORG_ID } from "renderer/lib/local-mode";
import { useLocalHostService } from "renderer/routes/_authenticated/providers/LocalHostServiceProvider";
import { WorkspaceTrpcProvider } from "../WorkspaceTrpcProvider";

interface WorkspaceContextValue {
	workspace: SelectV2Workspace;
	hostUrl: string;
	isLocal: boolean;
	hostReady: boolean;
}

const WorkspaceContext = createContext<WorkspaceContextValue | null>(null);

export function WorkspaceProvider({
	workspace,
	children,
}: {
	workspace: SelectV2Workspace;
	children: ReactNode;
}) {
	const { machineId, activeHostUrl } = useLocalHostService();
	const relayUrl = useRelayUrl();
	const linkedUrl = useLinkedHostUrl(workspace.hostId);
	const pendingDesktop = usePendingDesktopUrl();
	const isLocal = workspace.hostId === machineId && !linkedUrl;
	const hostUrl =
		linkedUrl ??
		(isLocal
			? activeHostUrl
			: workspace.organizationId === LOCAL_ORG_ID
				? null
				: `${relayUrl}/hosts/${buildHostRoutingKey(
						workspace.organizationId,
						workspace.hostId,
					)}`);

	if (!hostUrl) {
		return <div className="flex h-full w-full" />;
	}

	return (
		<WorkspaceContext.Provider
			value={{
				workspace,
				hostUrl,
				isLocal,
				hostReady: hostUrl !== pendingDesktop,
			}}
		>
			<WorkspaceTrpcProvider
				cacheKey={workspace.id}
				key={`${workspace.id}:${hostUrl}`}
				hostUrl={hostUrl}
				headers={() => getHostServiceHeaders(hostUrl)}
				wsToken={() => getHostServiceWsToken(hostUrl)}
			>
				{children}
			</WorkspaceTrpcProvider>
		</WorkspaceContext.Provider>
	);
}

export function useWorkspace(): WorkspaceContextValue {
	const ctx = useContext(WorkspaceContext);
	if (!ctx) {
		throw new Error("useWorkspace must be used within WorkspaceProvider");
	}
	return ctx;
}
