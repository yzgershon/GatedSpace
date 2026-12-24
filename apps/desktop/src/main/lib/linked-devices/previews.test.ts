import { expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import type { WebContents } from "electron";
import type { SessionRef } from "shared/linked-devices";
import { PreviewRelay } from "./previews";

const target = {
	workspaceId: "dev",
	key: `pane-${crypto.randomUUID()}`,
	provider: "codex" as const,
	sessionId: "saved",
	tabId: `agent-browser-${crypto.randomUUID()}`,
};
function fixture() {
	const ref: SessionRef = {
		...target,
		title: "Session",
		previews: [{ tabId: target.tabId, active: true, title: "Study" }],
	};
	const lease = Symbol();
	let authorized = true;
	let prepared = 0;
	const guest = Object.assign(new EventEmitter(), {
		url: "https://example.test/project?private=data",
		getURL() {
			return this.url;
		},
		getType: (): string => "webview",
		isDestroyed: () => false,
		navigationHistory: { canGoBack: () => true, canGoForward: () => false },
		reloads: 0,
		reload() {
			this.reloads++;
		},
		capturePage: async () => ({
			isEmpty: () => false,
			getSize: () => ({ width: 750, height: 480 }),
			toPNG: () => Buffer.from("lossless-frame"),
			toJPEG: () => Buffer.from("test-frame"),
		}),
	});
	const relay = new PreviewRelay(
		() => ref,
		{
			async prepareLinked(owner, workspace, tab) {
				expect(owner).toBe(`codex:${target.key}`);
				expect(workspace).toBe(target.workspaceId);
				expect(tab).toBe(target.tabId);
				prepared++;
				return lease;
			},
			ownsLinked: (_key, _workspace, _tab, l) => authorized && l === lease,
		},
		() => guest as unknown as WebContents,
	);
	const reload = (page: string) =>
		relay.act({ ...target, page, action: { type: "reload" } });
	return {
		relay,
		guest,
		ref,
		reload,
		preparations: () => prepared,
		revoke: () => {
			authorized = false;
		},
	};
}

test("a linked frame reuses the owned guest, strips the URL and sends identical pixels only once", async () => {
	const { relay, preparations } = fixture();
	const frame = await relay.frame(target);
	expect(frame.label).toBe("example.test");
	expect(JSON.stringify(frame)).not.toContain("private");
	expect(frame.image).toStartWith("data:image/jpeg;base64,");
	expect(await relay.frame({ ...target, previous: frame.digest })).toEqual({
		...frame,
		image: undefined,
	});
	expect(preparations()).toBe(1);
});

test("the new layout must paint before a changed viewport gets a new interactive token", async () => {
	const { relay, guest, reload, preparations } = fixture();
	const hostPaints: unknown[] = [];
	Object.assign(guest, {
		hostWebContents: {
			isDestroyed: () => false,
			async capturePage(rect: unknown, options: unknown) {
				hostPaints.push({ rect, options });
				return { toPNG: () => Buffer.from("private desktop content") };
			},
		},
	});
	const initial = await relay.frame(target);
	expect(hostPaints).toHaveLength(0);
	const viewport = { width: 720, height: 600, density: 2 };
	const capture = guest.capturePage;
	let paints = 0;
	guest.capturePage = async () => {
		const image = await capture();
		if (++paints > 1) image.getSize = () => ({ width: 1440, height: 1200 });
		return image;
	};
	const resized = await relay.frame({ ...target, viewport });
	expect(resized.image).toBe(
		`data:image/png;base64,${Buffer.from("lossless-frame").toString("base64")}`,
	);
	expect(hostPaints).toEqual(
		Array(2).fill({
			rect: { x: -8, y: -8, width: 1, height: 1 },
			options: { stayHidden: true, stayAwake: false },
		}),
	);
	expect(paints).toBe(2);
	expect(resized.page).not.toBe(initial.page);
	await expect(reload(initial.page)).rejects.toThrow();
	expect(
		(await relay.frame({ ...target, viewport, previous: resized.digest }))
			.image,
	).toBeUndefined();
	expect(hostPaints).toHaveLength(2);
	expect(preparations()).toBe(2);
	await reload(resized.page);
	expect(guest.reloads).toBe(1);
	const oldClient = await relay.frame(target);
	expect(oldClient.image).toStartWith("data:image/jpeg;");
	expect(oldClient.page).not.toBe(resized.page);
});

test("denies invalid viewport requests before touching a browser tab", async () => {
	const { relay, preparations } = fixture();
	for (const viewport of [
		{ width: 0, height: 600, density: 1 },
		{ width: 400, height: 600, density: Infinity },
		{ width: 4000, height: 4000, density: 3 },
		{ width: 400, height: 600, density: 2, url: "https://example.test/" },
	])
		await expect(relay.frame({ ...target, viewport })).rejects.toThrow();
	expect(preparations()).toBe(0);
});

test("same-URL navigation, a changed session and a revoked lease each invalidate input", async () => {
	const { relay, guest, ref, reload, revoke } = fixture();
	const { page } = await relay.frame(target);
	await reload(page);
	guest.emit("did-navigate");
	await expect(reload(page)).rejects.toThrow("page changed");
	const next = await relay.frame(target);
	expect(next.page).not.toBe(page);
	await expect(reload(page)).rejects.toThrow("page changed");
	ref.sessionId = "new";
	await expect(reload(next.page)).rejects.toThrow("conversation");
	ref.sessionId = target.sessionId;
	revoke();
	await expect(reload(next.page)).rejects.toThrow("page changed");
	expect(guest.reloads).toBe(1);
});

test("an in-flight capture cannot return pixels after a tab is closed or navigated", async () => {
	for (const change of ["closed", "navigated", "replaced"]) {
		const { relay, ref, guest, revoke } = fixture();
		const capture = guest.capturePage;
		guest.capturePage = async () => {
			if (change === "closed") ref.previews = [];
			else if (change === "navigated")
				guest.url = "https://login.example.test/";
			else revoke();
			return capture();
		};
		await expect(relay.frame(target)).rejects.toThrow();
	}
});

test("never capture a non-guest, unsupported URL, or another pane's page", async () => {
	for (const mode of ["window", "file", "password", "other"]) {
		const { relay, guest, ref } = fixture();
		let captured = false;
		const capture = guest.capturePage;
		guest.capturePage = async () => {
			captured = true;
			return capture();
		};
		if (mode === "window") guest.getType = () => "window";
		if (mode === "file") guest.url = "file:///private.txt";
		if (mode === "password") guest.url = "https://example.test/login";
		if (mode === "other") ref.workspaceId = "another";
		await expect(relay.frame(target)).rejects.toThrow();
		expect(captured).toBe(false);
	}
});

test("concurrent pulls on one tab are bounded, including when a capture fails", async () => {
	const { relay, guest } = fixture();
	const capture = guest.capturePage;
	guest.capturePage = async () => {
		throw new Error("no frame");
	};
	const first = relay.frame(target);
	const second = relay.frame(target);
	await Promise.all([
		expect(second).rejects.toThrow("last preview frame"),
		expect(first).rejects.toThrow("no frame"),
	]);
	guest.capturePage = capture;
	expect((await relay.frame(target)).back).toBe(true);
});
