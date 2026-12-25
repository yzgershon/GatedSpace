import { expect, test } from "bun:test";
import {
	type HostCatalog,
	supportsOllama,
	visibleHostCatalog,
} from "./linked-devices";

const windowsHost: HostCatalog = {
	machineId: "host",
	sessions: (["codex", "ollama", "claude", "gemini"] as const).map(
		(provider) => ({
			provider,
			key: provider,
			title: provider,
			workspaceId: "dev",
		}),
	),
};

test("Mac excludes local models from older Windows catalogs without losing other sessions", () => {
	const visible = visibleHostCatalog(windowsHost, "darwin");
	expect(supportsOllama(undefined, "darwin")).toBe(false);
	expect(supportsOllama({ supportsOllama: true }, "darwin")).toBe(false);
	expect(visible.sessions.map((s) => s.provider)).toEqual([
		"codex",
		"claude",
		"gemini",
	]);
	expect(windowsHost.sessions).toHaveLength(4);
});

test("Windows accepts legacy Windows providers and respects a Mac host's capabilities", () => {
	expect(supportsOllama(windowsHost, "win32")).toBe(true);
	expect(visibleHostCatalog(windowsHost, "win32")).toBe(windowsHost);
	const mac = { ...windowsHost, supportsOllama: false };
	expect(supportsOllama(mac, "win32")).toBe(false);
	expect(visibleHostCatalog(mac, "win32").sessions).toHaveLength(3);
});
