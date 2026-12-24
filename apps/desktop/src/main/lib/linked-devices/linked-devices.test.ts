import { expect, test } from "bun:test";
import {
	type LinkedCall,
	linkedPane,
	linkedPaneId,
	type SessionRef,
} from "shared/linked-devices";
import { authorize, resolveSessionRename, SingleDelivery } from "./access";
import { parseNetwork } from "./network";
import { applyFrame, diffFrame } from "./rpc";
import { allowedPath } from "./workspace-proxy";

const key = `pane-${crypto.randomUUID()}`;
const ref: SessionRef = {
	key,
	workspaceId: "work-test_423",
	provider: "codex",
	title: "My work",
};
const input = { key, workspaceId: ref.workspaceId };
const machineId = "test-desktop";

test("key roundtrip and isolation by desktop and workspace", () => {
	const pane = linkedPaneId(machineId, ref.workspaceId, key);
	expect(linkedPane(pane)).toEqual({
		key,
		machineId,
		workspaceId: ref.workspaceId,
	});
	expect(linkedPane(key)).toBeNull();
	expect(linkedPane(`${pane}/../../`)).toBeNull();
	expect(linkedPaneId("another", ref.workspaceId, key)).not.toBe(pane);
	expect(() => linkedPaneId(machineId, "../", key)).toThrow();
});

test("discovery accepts only computers with a Tailscale IPv4 and excludes self", () => {
	const self = {
		ID: "local",
		HostName: "Laptop",
		TailscaleIPs: ["100.100.1.2"],
		Online: true,
		OS: "windows",
	};
	const peer = {
		...self,
		ID: "remote",
		HostName: "Desktop",
		TailscaleIPs: ["fd00::1", "100.64.0.5"],
	};
	const network = parseNetwork({
		BackendState: "Running",
		Self: self,
		Peer: {
			a: self,
			b: peer,
			c: { ...peer, OS: "android" },
			d: { ...peer, TailscaleIPs: ["192.168.0.42"] },
			e: { ...peer, TailscaleIPs: ["100.128.0.1"] },
			invalid: {},
		},
	});
	expect(network.peers).toEqual([
		{ id: "remote", name: "Desktop", ip: "100.64.0.5", online: true },
	]);
	expect(() => parseNetwork({ BackendState: "Stopped", Self: self })).toThrow();
});

test("reject mismatched providers, sessions, workspaces, operation types and privileged methods", () => {
	authorize("codexSession.send", ref, input, false);
	authorize("codexSession.stream", ref, input, true);
	authorize("codexSession.linkedItem", ref, input, false);
	expect(() =>
		authorize("codexSession.linkedItem", ref, input, true),
	).toThrow();
	expect(() =>
		authorize(
			"codexSession.linkedItem",
			{ ...ref, provider: "claude" },
			input,
			false,
		),
	).toThrow();
	authorize(
		"claudeSession.limits",
		{ ...ref, provider: "claude" },
		input,
		false,
	);
	authorize("codexSession.limits", ref, input, false);
	for (const path of [
		"codexSession.start",
		"codexSession.close",
		"claudeSession.send",
		"codexSession.stream",
		"codexSession.send.extra",
		"auth.get",
		"usage.limitsFor",
		"agentAccounts.codexUsage",
		"linkedDevices.keepAwake",
		"codexSession.enableComputerControl",
		"sessionQueue.forget",
		"__proto__.get",
	]) {
		expect(() => authorize(path, ref, input, false)).toThrow();
	}
	expect(() =>
		authorize(
			"codexSession.send",
			ref,
			{ ...input, workspaceId: "wrong" },
			false,
		),
	).toThrow();
	expect(() =>
		authorize("codexSession.send", ref, { ...input, key: "wrong" }, false),
	).toThrow();
	expect(() =>
		authorize(
			"sessionQueue.enqueue",
			ref,
			{ ...input, prompt: { provider: "claude" } },
			false,
		),
	).toThrow();
	expect(() =>
		authorize(
			"claudeSession.history",
			{ ...ref, provider: "claude", sessionId: "A" },
			{ ...input, sessionId: "B" },
			false,
		),
	).toThrow();
});

test("workspace tunneling never accepts unrelated endpoints or mixed batches", () => {
	expect(allowedPath("/trpc/workspace.list,git.status?batch=1", false)).toBe(
		true,
	);
	expect(allowedPath("/terminal/session_1", true)).toBe(true);
	expect(allowedPath("/trpc/project.rename", false)).toBe(true);
	expect(allowedPath("/trpc/project.rename,project.delete", false)).toBe(false);
	expect(allowedPath("/trpc/project.create", false)).toBe(false);
	for (const path of [
		"/trpc/auth.session",
		"/trpc/git.status,auth.me",
		"/api/keys",
		"http://localhost/private",
		"/trpc/filesystem.read%2f..",
		"/trpc/git.status\n",
		"/trpc/../admin",
		"/events",
		"/terminal/foo",
	])
		expect(allowedPath(path, false)).toBe(false);
	for (const path of [
		"/terminal/../admin",
		"/events/",
		"/terminal/",
		"/trpc/workspace.list",
	])
		expect(allowedPath(path, true)).toBe(false);
});

test("in-flight sends are deduplicated by ID, a conflicting body fails, and distinct deliberate sends work", async () => {
	const delivery = new SingleDelivery();
	let calls = 0;
	const run = async () => ++calls;
	const op: LinkedCall = {
		machineId,
		path: "codexSession.send",
		input,
		requestId: crypto.randomUUID(),
	};
	expect(
		await Promise.all([delivery.invoke(op, run), delivery.invoke(op, run)]),
	).toEqual([1, 1]);
	expect(() =>
		delivery.invoke({ ...op, input: { ...input, text: "other" } }, run),
	).toThrow("Conflicting");
	expect(
		await delivery.invoke({ ...op, requestId: crypto.randomUUID() }, run),
	).toBe(2);
	expect(calls).toBe(2);
});

test("text deltas preserve Unicode, escaping, appends, truncations and whole replacements", () => {
	const first = JSON.stringify({
		body: "🌙".repeat(50000),
		line: "abc",
		tail: "end".repeat(100),
	});
	const next = first.replace("abc", "new 🌟");
	expect(Buffer.byteLength(diffFrame(first, next))).toBeLessThan(60);
	let previous = "";
	for (const body of [
		first,
		next,
		next.replaceAll("🌙", "🌞"),
		first.slice(0, -1000),
		`${first}\n`,
		first,
		"🌑",
		"",
		next,
	]) {
		const frame = diffFrame(previous, body);
		expect(applyFrame(previous, frame)).toBe(body);
		previous = body;
	}
	for (const bad of ['+[1,99,"x"]', '+[-1,0,"x"]', "+[0,0,123]", "invalid"])
		expect(() => applyFrame("a", bad)).toThrow();
});

test("a rename only addresses the exact published conversation, including dormant tabs", () => {
	const slot: SessionRef = { ...ref, status: "dormant", sessionId: "thread" };
	const catalog = new Map([[key, slot]]);
	const request = {
		...input,
		provider: ref.provider,
		sessionId: "thread",
		title: "  My new name ",
	};
	expect(resolveSessionRename(request, catalog)).toEqual({
		ref: { provider: "codex", key, id: "thread" },
		title: "My new name",
	});
	for (const patch of [
		{ key: `pane-${crypto.randomUUID()}` },
		{ workspaceId: "elsewhere" },
		{ provider: "claude" },
		{ sessionId: "other" },
		{ sessionId: undefined },
		{ title: "  " },
		{ title: "a".repeat(121) },
		{ id: "another" },
	])
		expect(() =>
			resolveSessionRename({ ...request, ...patch }, catalog),
		).toThrow();
	expect(() => resolveSessionRename(request, new Map())).toThrow();
});
