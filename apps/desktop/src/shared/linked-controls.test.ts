import { expect, test } from "bun:test";
import { hostCatalogSchema, type SessionRef } from "./linked-devices";
import { fullAccess, modeRequest, resolveModeTarget } from "./linked-mode";
import {
	actionRequest,
	frameRequest,
	previewLabel,
	resolvePreviewTarget,
} from "./linked-preview";

const id = {
	key: `pane-${crypto.randomUUID()}`,
	workspaceId: "dev-a",
	sessionId: "saved-thread",
	provider: "codex" as const,
};
const tabId = `agent-browser-${crypto.randomUUID()}`;
const ref: SessionRef = {
	...id,
	status: "idle",
	title: "Design",
	codexMode: "default",
	previews: [{ tabId, title: "Study", active: true }],
};
const permission = { ...id, expected: "default", mode: "full-access" };
const preview = { ...id, tabId };
test("older hosts remain readable without silently enabling controls", () => {
	const catalog = hostCatalogSchema.parse({
		machineId: "desktop",
		sessions: [{ ...id, title: "A" }],
	});
	expect(catalog.supportsSessionModes).toBeUndefined();
	expect(catalog.supportsPreviews).toBeUndefined();
	expect(() =>
		resolveModeTarget(modeRequest.parse(permission), catalog.sessions[0]),
	).toThrow();
});
test("mode requests accept provider presets only, on the current idle conversation", () => {
	const change = modeRequest.parse(permission);
	expect(resolveModeTarget(change, ref)).toBe(ref);
	expect(fullAccess(change.mode)).toBe(true);
	expect(fullAccess("bypassPermissions")).toBe(true);
	expect(fullAccess("manual")).toBe(false);
	for (const props of [
		{ mode: "bypassPermissions" },
		{ mode: "other" },
		{ provider: "claude" },
		{ confirmed: true },
		{ configDir: "path" },
		{ key: "other" },
		{ args: ["--unsafe"] },
	])
		expect(modeRequest.safeParse({ ...permission, ...props }).success).toBe(
			false,
		);
	for (const props of [
		{ key: "other" },
		{ workspaceId: "other" },
		{ sessionId: undefined },
		{ sessionId: "shifted" },
		{ provider: "claude" as const },
		{ codexMode: "plan" as const },
	])
		expect(() => resolveModeTarget(change, { ...ref, ...props })).toThrow();
	for (const status of ["working", "dormant", "attention", undefined] as const)
		expect(() => resolveModeTarget(change, { ...ref, status })).toThrow();
	const other = modeRequest.parse({
		...id,
		provider: "claude",
		expected: "manual",
		mode: "acceptEdits",
	});
	expect(
		resolveModeTarget(other, {
			...ref,
			provider: "claude",
			status: "completed",
			mode: "manual",
		}).title,
	).toBe("Design");
});
test("preview requests bind to a specific agent, thread, workspace and existing tab", () => {
	expect(resolvePreviewTarget(frameRequest.parse(preview), ref)).toBe(
		`codex:${id.key}`,
	);
	for (const props of [
		{ key: "other" },
		{ tabId: "other" },
		{ workspaceId: "other" },
		{ sessionId: "other" },
		{ provider: "claude" as const },
	])
		expect(() => resolvePreviewTarget({ ...preview, ...props }, ref)).toThrow();
	expect(() =>
		resolvePreviewTarget(preview, { ...ref, previews: [] }),
	).toThrow();
	expect(
		frameRequest.safeParse({ ...preview, url: "http://localhost/" }).success,
	).toBe(false);
	expect(
		frameRequest.safeParse({ ...preview, tabId: "webview-12" }).success,
	).toBe(false);
	expect(
		previewLabel("http://localhost:3010/private-path?token=not-public"),
	).toBe("localhost:3010");
	expect(
		previewLabel(`gatedspace-preview://${"0".repeat(32)}/index.html`),
	).toBe("Saved preview");
	for (const url of [
		"file:///tmp/secret",
		"about:blank",
		"javascript:alert()",
		"https://user:pass@host/",
		"https://accounts.google.com",
		"https://example.test/oauth/authorize",
	])
		expect(previewLabel(url)).toBeNull();
});
test("guest action schema excludes navigation targets, raw input, unbounded pointers and scripts", () => {
	const page = crypto.randomUUID();
	const valid = (action: unknown) =>
		actionRequest.safeParse({ ...preview, page, action }).success;
	expect(valid({ type: "click", x: 0.7, y: 0.3 })).toBe(true);
	expect(
		valid({ type: "scroll", x: 0.7, y: 0.3, deltaX: 0, deltaY: -50 }),
	).toBe(true);
	for (const action of [
		{ type: "click", x: 1.5, y: 0 },
		{ type: "scroll", x: 0, y: 0, deltaX: 0, deltaY: 5000 },
		{ type: "key", key: "Ctrl+V" },
		{ type: "key", key: "s" },
		{ type: "js", source: "alert()" },
		{ type: "navigate", url: "file:///tmp" },
		{ type: "reload", url: "https://example.com/" },
	])
		expect(valid(action)).toBe(false);
});
