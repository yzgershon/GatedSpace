import { expect, mock, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { DashboardSidebarWorkspace } from "../../../../types";

mock.module("renderer/hotkeys", () => ({
	useHotkeyDisplay: () => ({ keys: ["Unassigned"] }),
}));
mock.module("./components/LinkedTaskSection", () => ({
	LinkedTaskSection: () => null,
}));

const { DashboardSidebarWorkspaceHoverCardContent } = await import(
	"./DashboardSidebarWorkspaceHoverCardContent"
);

function renderCard(linkedComputer?: string, online = true) {
	const workspace: DashboardSidebarWorkspace = {
		id: "checkout",
		projectId: "project",
		hostId: linkedComputer ? "remote" : "here",
		hostType: linkedComputer ? "remote-device" : "local-device",
		type: "main",
		linkedComputer,
		hostIsOnline: linkedComputer ? online : null,
		name: linkedComputer ? "Example" : "local",
		branch: "main",
		accentColor: null,
		pullRequest: null,
		repoUrl: null,
		branchExistsOnRemote: false,
		previewUrl: null,
		needsRebase: null,
		behindCount: null,
		createdAt: new Date(),
		updatedAt: new Date(),
		taskId: null,
		pendingTransaction: null,
	};
	return renderToStaticMarkup(
		<DashboardSidebarWorkspaceHoverCardContent
			workspace={workspace}
			onEditBranchClick={() => {}}
		/>,
	);
}

test("paired hover card identifies the desktop and keeps the branch read-only", () => {
	for (const online of [true, false]) {
		const card = renderCard("Build PC", online);
		expect(card).toContain("Example");
		expect(card).toContain("Build PC");
		expect(card).toContain(">main<");
		expect(card.includes("Offline")).toBe(!online);
		expect(card).not.toContain("Rename branch");
		expect(card).not.toContain(">local<");
	}
});

test("the local checkout retains its branch control", () => {
	const card = renderCard();
	expect(card).toContain(">local<");
	expect(card).toContain("Rename branch");
	expect(card).not.toContain("Offline");
});
