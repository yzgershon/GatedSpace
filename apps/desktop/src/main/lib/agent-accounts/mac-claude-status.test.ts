import { expect, test } from "bun:test";
import { MacClaudeStatus } from "./mac-claude-status";

test("Mac profile checks coalesce, isolate accounts and recheck after logout", async () => {
	let calls = 0;
	let signedIn = true;
	const status = new MacClaudeStatus(async (dir) => {
		calls++;
		return dir === "one" && signedIn;
	});
	await Promise.all([
		status.refresh("one"),
		status.refresh("one"),
		status.refresh("two"),
	]);
	await status.refresh("one");
	expect(calls).toBe(2);
	expect(status.ready("one")).toBe(true);
	expect(status.signedOut("two")).toBe(true);
	signedIn = false;
	await status.refresh("one", true);
	expect(status.ready("one")).toBe(false);
	expect(status.signedOut("one")).toBe(true);
});

test("An unavailable CLI is not evidence that an existing profile can be overwritten", async () => {
	const status = new MacClaudeStatus(async () => {
		throw new Error("unavailable");
	});
	await status.refresh("one");
	expect(status.ready("one")).toBe(false);
	expect(status.signedOut("one")).toBe(false);
});

test("An older check cannot reverse a verified browser login", async () => {
	const status = new MacClaudeStatus(async () => false);
	const checking = status.refresh("one");
	status.connected("one");
	await checking;
	expect(status.ready("one")).toBe(true);
});
