import { describe, expect, test } from "bun:test";
import {
	acquireDocument,
	dispatchFsEvent,
	getDocument,
	refreshWorkspaceDocuments,
	releaseDocument,
} from "./fileDocumentStore";

type Client = Parameters<typeof acquireDocument>[2];

const tree = "C:\\Dev\\Project/src/index.ts";
const native = "c:\\Dev\\Project\\src\\index.ts";
const text = (content: string) => ({
	kind: "text",
	content,
	byteLength: content.length,
	revision: `version-${content}`,
});
const tick = () => Bun.sleep(0);

function fixture(deferLoad = false) {
	const id = crypto.randomUUID();
	const requests: string[] = [];
	const writes: unknown[] = [];
	let read = async () => text("initial");
	let write: () => Promise<
		{ ok: true; revision: string } | { ok: false; reason: "conflict" }
	> = async () => ({ ok: false, reason: "conflict" });
	const client = {
		filesystem: {
			readFile: {
				query({ absolutePath }: { absolutePath: string }) {
					requests.push(absolutePath);
					return read();
				},
			},
			writeFile: {
				async mutate(input: unknown) {
					writes.push(input);
					return write();
				},
			},
		},
	} as unknown as Client;
	const file = acquireDocument(id, tree, client, { deferLoad });
	return {
		file,
		id,
		requests,
		writes,
		onRead(next: typeof read) {
			read = next;
		},
		onWrite(next: typeof write) {
			write = next;
		},
		update() {
			dispatchFsEvent(id, { kind: "update", absolutePath: native });
		},
		release() {
			releaseDocument(id, file.absolutePath);
		},
	};
}

describe("workspace editor across computer links", () => {
	test("two panes saving the same draft while the host is slow share a write", async () => {
		const f = fixture();
		await tick();
		const first = Promise.withResolvers<{ ok: true; revision: string }>();
		f.onWrite(() => first.promise);
		f.file.setContent("A");
		const save = f.file.save();
		const pane = getDocument(f.id, native);
		if (!pane) throw new Error("Missing second view of the open file");
		const second = pane.save();
		await tick();
		expect(f.writes).toHaveLength(1);
		expect(f.file.pendingSave).toBe(true);
		f.file.setContent("initial");
		expect(f.file.dirty).toBe(true);
		first.resolve({ ok: true, revision: "host-A" });
		expect(await save).toEqual(await second);
		expect(f.writes).toHaveLength(1);
		expect(f.file.pendingSave).toBe(false);
		expect(f.file.dirty).toBe(true);
		expect(f.file.content).toMatchObject({
			value: "initial",
			revision: "host-A",
		});
		f.release();
	});

	test("a second save uses the confirmed revision and excludes subsequent typing", async () => {
		const f = fixture();
		await tick();
		const first = Promise.withResolvers<{ ok: true; revision: string }>();
		f.onWrite(() => first.promise);
		f.file.setContent("A");
		const save = f.file.save();
		await tick();
		f.file.setContent("B");
		const second = f.file.save();
		f.file.setContent("unsaved");
		await tick();
		expect(f.writes).toHaveLength(1);
		f.onWrite(async () => ({ ok: true, revision: "host-B" }));
		first.resolve({ ok: true, revision: "host-A" });
		await save;
		expect(await second).toEqual({ status: "saved", revision: "host-B" });
		expect(f.writes).toEqual([
			expect.objectContaining({
				content: "A",
				precondition: { ifMatch: "version-initial" },
			}),
			expect.objectContaining({
				content: "B",
				precondition: { ifMatch: "host-A" },
			}),
		]);
		expect(f.file.dirty).toBe(true);
		expect(f.file.content).toMatchObject({
			value: "unsaved",
			revision: "host-B",
		});
		f.release();
	});

	test("a host edit made before the save acknowledgement is picked up", async () => {
		const f = fixture();
		await tick();
		const first = Promise.withResolvers<{ ok: true; revision: string }>();
		f.onWrite(() => first.promise);
		f.file.setContent("A");
		const save = f.file.save();
		await tick();
		f.onRead(async () => text("host-after-A"));
		f.update();
		expect(f.requests).toHaveLength(1);
		first.resolve({ ok: true, revision: "host-A" });
		await save;
		await tick();
		expect(f.file.content).toMatchObject({ value: "host-after-A" });
		expect(f.file.dirty).toBe(false);
		expect(f.writes).toHaveLength(1);
		f.release();
	});

	for (const outcome of ["conflict", "disconnect", "rename"] as const) {
		test(`no extra write after a ${outcome} during a slow save`, async () => {
			const f = fixture();
			await tick();
			const first = Promise.withResolvers<
				{ ok: true; revision: string } | { ok: false; reason: "conflict" }
			>();
			f.onWrite(() => first.promise);
			f.file.setContent("A");
			const save = f.file.save();
			await tick();
			f.file.setContent("B");
			const again = f.file.save();
			if (outcome === "rename") {
				dispatchFsEvent(f.id, {
					kind: "rename",
					oldAbsolutePath: native,
					absolutePath: "C:/Dev/Project/moved.ts",
				});
				first.resolve({ ok: true, revision: "moved" });
			} else if (outcome === "disconnect") {
				first.reject(new Error("unreachable"));
			} else {
				first.resolve({ ok: false, reason: "conflict" });
			}
			await save;
			expect((await again).status).toBe(
				outcome === "conflict" ? "conflict" : "error",
			);
			expect(f.writes).toHaveLength(1);
			expect(f.file.pendingSave).toBe(false);
			expect(f.file.dirty).toBe(true);
			expect(f.file.content).toMatchObject({ value: "B" });
			f.release();
		});
	}

	test("a mixed-separator tree path and Windows watch event reach the same buffer", async () => {
		const f = fixture();
		await tick();
		expect(getDocument(f.id, native)?.id).toBe(f.file.id);
		f.onRead(async () => text("from desktop"));
		dispatchFsEvent("other", { kind: "update", absolutePath: native });
		expect(f.requests).toHaveLength(1);
		f.update();
		await tick();
		expect(f.file.content).toMatchObject({ value: "from desktop" });
		dispatchFsEvent(f.id, {
			kind: "rename",
			oldAbsolutePath: native,
			absolutePath: "C:\\Dev\\Project\\next.ts",
		});
		await tick();
		expect(getDocument(f.id, tree)).toBeNull();
		expect(getDocument(f.id, "c:/Dev/Project/next.ts")?.id).toBe(f.file.id);
		f.release();
	});

	test("typing while a slow refresh is in flight protects the draft and the original revision", async () => {
		const f = fixture();
		await tick();
		let finish!: (result: ReturnType<typeof text>) => void;
		f.onRead(
			() =>
				new Promise((resolve) => {
					finish = resolve;
				}),
		);
		f.update();
		f.file.setContent("draft");
		finish(text("delayed"));
		await tick();
		expect(f.file.content).toMatchObject({
			value: "draft",
			revision: "version-initial",
		});
		f.onRead(async () => text("desktop"));
		f.update();
		expect(f.file.hasExternalChange).toBe(true);
		refreshWorkspaceDocuments(f.id);
		expect(f.requests).toHaveLength(2);
		expect(await f.file.save()).toEqual({
			status: "conflict",
			diskContent: "desktop",
		});
		expect(f.writes).toEqual([
			expect.objectContaining({ precondition: { ifMatch: "version-initial" } }),
		]);
		f.onRead(async () => {
			throw new Error("link paused");
		});
		await expect(f.file.resolveConflict("reload")).rejects.toThrow(
			"link paused",
		);
		expect(f.file.content).toMatchObject({ value: "draft" });
		expect(f.file.dirty).toBe(true);
		f.onRead(async () => text("desktop"));
		await f.file.resolveConflict("reload");
		expect(f.file.content).toMatchObject({ value: "desktop" });
		expect(f.file.dirty).toBe(false);
		expect(f.file.conflict).toBeNull();
		f.release();
	});

	test("cold offline opens wait for reconnect and refresh missed changes without writing", async () => {
		const f = fixture(true);
		expect(f.requests).toHaveLength(0);
		refreshWorkspaceDocuments("different");
		expect(f.requests).toHaveLength(0);
		refreshWorkspaceDocuments(f.id);
		await tick();
		expect(f.file.content).toMatchObject({ value: "initial" });
		f.onRead(async () => text("missed edit"));
		refreshWorkspaceDocuments(f.id);
		await tick();
		expect(f.file.content).toMatchObject({ value: "missed edit" });
		f.onRead(async () => {
			throw new Error("offline");
		});
		f.update();
		await tick();
		expect(f.file.content).toMatchObject({ value: "missed edit" });
		expect(f.writes).toHaveLength(0);
		f.release();
	});

	test("a late read cannot revert a newer desktop edit or a deletion", async () => {
		const f = fixture();
		await tick();
		let finish!: (result: ReturnType<typeof text>) => void;
		f.onRead(
			() =>
				new Promise((resolve) => {
					finish = resolve;
				}),
		);
		f.update();
		f.onRead(async () => text("newest"));
		f.update();
		await tick();
		finish(text("old"));
		await tick();
		expect(f.file.content).toMatchObject({ value: "newest" });
		f.onRead(
			() =>
				new Promise((resolve) => {
					finish = resolve;
				}),
		);
		f.update();
		dispatchFsEvent(f.id, { kind: "delete", absolutePath: native });
		finish(text("deleted"));
		await tick();
		expect(f.file.orphaned).toBe(true);
		expect(f.file.content).toMatchObject({ value: "newest" });
		f.onRead(async () => text("returned"));
		dispatchFsEvent(f.id, { kind: "create", absolutePath: native });
		await tick();
		expect(f.file.orphaned).toBe(false);
		f.release();
	});
});
