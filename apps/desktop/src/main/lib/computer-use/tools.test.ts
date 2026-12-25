import { expect, test } from "bun:test";
import { computerToolsFor } from "./tools";

test("Claude discovers the same controls as Codex, scoped to the pane that registered the bridge", async () => {
	const entries = computerToolsFor("claude:fixture", "win32");
	const codex = computerToolsFor("codex", "win32");
	expect(entries.map((e) => e.definition)).toEqual(
		codex.map((e) => e.definition),
	);
	expect(entries.map((e) => e.definition.name).sort()).toEqual([
		"computer_call",
		"computer_release",
		"computer_request",
		"computer_tools",
	]);
	for (const entry of entries) {
		for (const session of ["claude:other", "codex:fixture"]) {
			const denied = await entry.run({ session });
			expect(denied).toMatchObject({ isError: true });
			expect(JSON.stringify(denied.content)).toContain("this pane");
		}
	}
	const discovery = entries.find((e) => e.definition.name === "computer_tools");
	const unapproved = await discovery?.run({ session: "claude:fixture" });
	expect(JSON.stringify(unapproved?.content)).toContain("user must enable");
	const otherProvider = await codex
		.find((e) => e.definition.name === "computer_tools")
		?.run({ session: "claude:fixture" });
	expect(JSON.stringify(otherProvider?.content)).toContain("this pane");
});

test("Mac panes do not offer Windows computer control", () => {
	expect(computerToolsFor("codex", "darwin")).toEqual([]);
	expect(computerToolsFor("claude:fixture", "darwin")).toEqual([]);
});
