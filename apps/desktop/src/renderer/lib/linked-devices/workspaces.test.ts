import { describe, expect, test } from "bun:test";
import { PLATFORM } from "renderer/hotkeys/registry";
import { LOCAL_ORG_ID } from "renderer/lib/local-mode";
import {
	directProjectNames,
	directWorkspaceHost,
	distinguishLinkedProjects,
	linkedWorkspaceHint,
} from "./workspaces";

const row = {
	hostId: "desktop-id",
	source: "host",
	organizationId: LOCAL_ORG_ID,
	hostReachable: true,
	type: "main",
	worktreePath: "C:\\Dev\\Example\\",
	projectId: "p",
} as const;
const pair = ["laptop-id", true, row.hostId, "Desktop"] as const;
const ready = {
	desktop: "Desktop",
	connected: true,
	hasRows: false,
	status: "success",
} as const;

describe("direct workspaces", () => {
	test("matching project names include their computer in menus and group headings", () => {
		const here = {
			projectId: "a",
			projectName: "Example",
			hostId: "l",
			hostName: "This PC",
		};
		const there = {
			...here,
			projectId: "b",
			projectName: "example",
			hostId: "d",
			hostName: "Desk",
			isLinkedDesktop: true,
		};
		const single = { ...there, projectId: "c", projectName: "Other" };
		expect(
			distinguishLinkedProjects([here, there, there, single]).map(
				(r) => r.projectName,
			),
		).toEqual([
			"Example · This PC",
			"example · Desk",
			"example · Desk",
			"Other",
		]);
		expect(
			distinguishLinkedProjects([here, { ...there, projectId: "a" }])[0],
		).toBe(here);
		expect(distinguishLinkedProjects([here, here])[0]).toBe(here);
	});

	test("the paired desktop needs no hosted sync records", () => {
		expect(directWorkspaceHost(row, ...pair)).toEqual({
			name: "Desktop",
			isOnline: true,
			linked: true,
		});
		expect(
			directWorkspaceHost({ ...row, hostReachable: false }, ...pair),
		).toEqual({ name: "Desktop", isOnline: false, linked: true });
	});
	test("a public local project is identified separately from a paired PC", () => {
		expect(
			directWorkspaceHost({ ...row, hostId: "laptop-id" }, ...pair),
		).toEqual({
			name: PLATFORM === "mac" ? "This Mac" : "This PC",
			isOnline: true,
			linked: false,
		});
		expect(directWorkspaceHost(row, row.hostId, false)).toBeNull();
	});
	test("ignore unpaired, foreign and cloud rows even with a matching project ID", () => {
		expect(directWorkspaceHost(row, "laptop-id", true)).toBeNull();
		expect(
			directWorkspaceHost({ ...row, hostId: "unrelated" }, ...pair),
		).toBeNull();
		expect(
			directWorkspaceHost({ ...row, organizationId: "other" }, ...pair),
		).toBeNull();
		expect(
			directWorkspaceHost({ ...row, source: "cloud" }, ...pair),
		).toBeNull();
	});
	test("desktop project metadata wins over cached folders, never another host", () => {
		const project = {
			hostUrl: "here",
			id: "p",
			name: "Local",
			repoName: "example",
			repoPath: "D:\\Other",
		};
		expect(
			directProjectNames([row], [project], row.hostId, "there").get("p"),
		).toBe("Example");
		expect(
			directProjectNames(
				[{ ...row, type: "worktree" }],
				[project],
				row.hostId,
				null,
			).has("p"),
		).toBe(false);
		expect(
			directProjectNames(
				[row],
				[project, { ...project, hostUrl: "there", name: "Remote" }],
				row.hostId,
				"there",
			).get("p"),
		).toBe("Remote");
		expect(
			directProjectNames([{ ...row, source: "cloud" }], [], row.hostId, null)
				.size,
		).toBe(0);
		expect(directProjectNames([row], [project], undefined, null).size).toBe(0);
	});
});

describe("pairing guidance", () => {
	test("waits for an actual empty result before recommending a desktop folder", () => {
		expect(
			linkedWorkspaceHint({ ...ready, status: "pending" })?.title,
		).toContain("Loading");
		expect(
			linkedWorkspaceHint({ ...ready, status: undefined })?.title,
		).toContain("Loading");
		expect(linkedWorkspaceHint({ ...ready, status: "error" })?.title).toContain(
			"refresh",
		);
		expect(linkedWorkspaceHint(ready)?.title).toBe("Open a project on Desktop");
		expect(linkedWorkspaceHint(ready)?.browse).toBe(false);
	});
	test("retains access to last-seen workspaces while showing the connection state", () => {
		expect(linkedWorkspaceHint({ ...ready, hasRows: true })?.browse).toBe(true);
		const lastSeen = linkedWorkspaceHint({
			...ready,
			hasRows: true,
			connected: false,
		});
		expect(lastSeen?.browse).toBe(true);
		expect(lastSeen?.title).toContain("Reconnecting");
		expect(linkedWorkspaceHint({ ...ready, connected: false })?.browse).toBe(
			false,
		);
	});
	test("guides the desktop owner and leaves unpaired setup alone", () => {
		expect(
			linkedWorkspaceHint({ ...ready, desktop: undefined, client: "Laptop" })
				?.body,
		).toContain("Laptop");
		expect(linkedWorkspaceHint({ ...ready, desktop: undefined })).toBeNull();
	});
});
