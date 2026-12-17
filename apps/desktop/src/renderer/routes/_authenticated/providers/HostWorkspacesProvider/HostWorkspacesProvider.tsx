import { createContext, type ReactNode, useContext } from "react";
import {
	type UseHostWorkspacesResult,
	useHostWorkspacesSource,
} from "renderer/hooks/host-workspaces/useHostWorkspaces";
import { LinkedLayouts } from "renderer/lib/linked-devices/LinkedLayouts";
import { useDeviceLinks } from "renderer/lib/linked-devices/store";

const HostWorkspacesContext = createContext<UseHostWorkspacesResult | null>(
	null,
);

/**
 * Runs the per-host workspace fan-out once (queries, event subscriptions,
 * IndexedDB snapshots) and shares the merged result — consumers must not
 * call the source hook directly or every call site would duplicate the
 * subscriptions.
 */
export function HostWorkspacesProvider({ children }: { children: ReactNode }) {
	const value = useHostWorkspacesSource();
	const linked = useDeviceLinks(
		(s) => s.hosting || !!s.desktop || s.incoming.length > 0,
	);
	return (
		<HostWorkspacesContext.Provider value={value}>
			{linked && <LinkedLayouts />}
			{children}
		</HostWorkspacesContext.Provider>
	);
}

/**
 * The workspace read path: every known host's workspaces, merged — local
 * host live (works offline), remote hosts live or last-seen. Replaces
 * `useLiveQuery` over the Electric `v2Workspaces` collection.
 */
export function useHostWorkspaces(): UseHostWorkspacesResult {
	const value = useContext(HostWorkspacesContext);
	if (!value) {
		throw new Error(
			"useHostWorkspaces must be used within HostWorkspacesProvider",
		);
	}
	return value;
}
