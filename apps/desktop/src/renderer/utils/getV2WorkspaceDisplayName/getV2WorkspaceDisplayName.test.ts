import { describe, expect, it } from "bun:test";
import { getV2WorkspaceDisplayName } from "./getV2WorkspaceDisplayName";

describe("getV2WorkspaceDisplayName", () => {
	it("displays the main checkout on this computer as 'local'", () => {
		expect(
			getV2WorkspaceDisplayName({
				type: "main",
				name: "some custom name",
				branch: "main",
			}),
		).toBe("local");
	});

	it("shows the paired computer for its main checkout and keeps named worktrees", () => {
		const linked = {
			linkedComputer: "Build PC",
			name: "Review changes",
			branch: "main",
		};
		expect(getV2WorkspaceDisplayName({ ...linked, type: "main" })).toBe(
			"Build PC",
		);
		expect(getV2WorkspaceDisplayName({ ...linked, type: "worktree" })).toBe(
			"Review changes",
		);
	});

	it("uses the worktree workspace name when set", () => {
		expect(
			getV2WorkspaceDisplayName({
				type: "worktree",
				name: "Fix login bug",
				branch: "fix-login-bug",
			}),
		).toBe("Fix login bug");
	});

	it("falls back to the branch for unnamed worktree workspaces", () => {
		expect(
			getV2WorkspaceDisplayName({
				type: "worktree",
				name: "",
				branch: "fix-login-bug",
			}),
		).toBe("fix-login-bug");
	});
});
