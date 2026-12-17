import { describe, expect, test } from "bun:test";
import {
	getHostWorkspacesQueryKey,
	type HostWorkspaceRow,
	type HostWorkspacesQueryTarget,
	hostSnapshotKey,
	isHostWorkspacesReady,
	mergeHostWorkspaces,
} from "./useHostWorkspaces.utils";

describe("installed workspace isolation", () => {
	const target: HostWorkspacesQueryTarget = {
		organizationId: "local",
		machineId: "desktop",
		isLocal: false,
		hostUrl: null,
	};
	const first = { ...target, linkCacheId: "first" };
	const second = { ...target, linkCacheId: "second" };

	test("only a paired host labels its live and cached workspaces with the computer name", () => {
		const row = {
			id: "workspace",
			hostId: target.machineId,
			organizationId: target.organizationId,
		} as HostWorkspaceRow;
		for (const reachable of [true, false]) {
			const [desktop, other, cloud] = mergeHostWorkspaces({
				hostResults: [
					{
						target: { ...first, linkedComputer: "Build PC" },
						rows: [row],
						reachable,
					},
					{
						target: { ...target, machineId: "other" },
						rows: [{ ...row, id: "other", hostId: "other" }],
						reachable,
					},
				],
				cloudRows: [{ ...row, id: "cloud", hostId: "cloud" }],
			});
			expect(desktop.linkedComputer).toBe("Build PC");
			expect(desktop.hostReachable).toBe(reachable);
			expect(other.linkedComputer).toBeUndefined();
			expect(cloud.linkedComputer).toBeUndefined();
		}
	});

	test("last-seen desktop projects persist across reconnects only within the same pairing", () => {
		expect(hostSnapshotKey(target)).toBe("host-workspaces:v1:local:desktop");
		const reconnected = { ...first, hostUrl: "http://localhost:9001" };
		expect(hostSnapshotKey(reconnected)).toBe(hostSnapshotKey(first));
		for (const other of [target, second]) {
			expect(hostSnapshotKey(other)).not.toBe(hostSnapshotKey(first));
			expect(getHostWorkspacesQueryKey(other)).not.toEqual(
				getHostWorkspacesQueryKey(first),
			);
		}
	});

	test("a stale relay entry cannot fill in while the paired PC is still connecting", () => {
		const cloudRows = [
			{ id: "wrong-project", hostId: "desktop" },
			{ id: "separate-project", hostId: "another-desktop" },
		] as Parameters<typeof mergeHostWorkspaces>[0]["cloudRows"];
		const merged = mergeHostWorkspaces({
			cloudRows,
			hostResults: [{ target: first, rows: undefined, reachable: false }],
		});
		expect(merged.map((row) => row.id)).toEqual(["separate-project"]);
	});
});

describe("isHostWorkspacesReady", () => {
	test("is NOT ready before the host service has been asked to start", () => {
		// THE regression, and the one that survived the first attempt at this fix.
		// At cold launch nothing has started yet, so no host has been discovered,
		// so the settlement check runs over an empty array — and `[].every()` is
		// true. Reporting ready here is what made a restored workspace route
		// render "Workspace not found" on every single launch.
		expect(
			isHostWorkspacesReady({
				targetsSettled: true,
				activeHostUrl: null,
				hostServiceSettled: false,
			}),
		).toBe(false);
	});

	test("is ready once the local host URL is known and queries settled", () => {
		expect(
			isHostWorkspacesReady({
				targetsSettled: true,
				activeHostUrl: "http://127.0.0.1:55155",
				hostServiceSettled: true,
			}),
		).toBe(true);
	});

	test("stays not-ready while a discovered host is still in flight", () => {
		expect(
			isHostWorkspacesReady({
				targetsSettled: false,
				activeHostUrl: "http://127.0.0.1:55155",
				hostServiceSettled: true,
			}),
		).toBe(false);
	});

	test("does not hang forever when the host service fails to start", () => {
		// Settled without a URL means we tried and it did not work. Showing the
		// real (empty) state plus the provider's error beats a spinner that never
		// resolves.
		expect(
			isHostWorkspacesReady({
				targetsSettled: true,
				activeHostUrl: null,
				hostServiceSettled: true,
			}),
		).toBe(true);
	});

	test("a URL alone is enough — settlement of the start is not required", () => {
		// The connection can be seeded from the start mutation's own result before
		// its onSettled has run. Having the port IS the answer.
		expect(
			isHostWorkspacesReady({
				targetsSettled: true,
				activeHostUrl: "http://127.0.0.1:55155",
				hostServiceSettled: false,
			}),
		).toBe(true);
	});
});
