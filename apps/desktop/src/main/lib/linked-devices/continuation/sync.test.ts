import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	rm,
	unlink,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FolderStatus } from "shared/linked-continuation";
import { bindRoot } from "./files";
import { type FolderOp, FolderReplica } from "./replica";
import { FolderSync, newConfig, type SyncConfig } from "./sync";

let root: string,
	a: string,
	b: string,
	remote: FolderReplica,
	sync: FolderSync,
	config: SyncConfig,
	status: FolderStatus;
const noop = () => {};
let interrupt = false;
const calls: FolderOp[] = [];
let signal = 0;
const start = () =>
	new FolderSync(config, join(root, "state"), {
		desktop: async (op) => {
			calls.push(op);
			const result = await remote.call(JSON.parse(JSON.stringify(op)), noop);
			if (interrupt && op.type === "write") {
				interrupt = false;
				throw new Error("Lost connection after save");
			}
			return JSON.parse(JSON.stringify(result));
		},
		guard: noop,
		configure: (value) => {
			config = value;
		},
		changed: () => signal++,
		update: (value) => {
			status = value;
		},
	});
const save = (dir: string, file: string, data: string) =>
	writeFile(join(dir, "work", file), data);
const read = (dir: string, file: string) =>
	readFile(join(dir, "work", file), "utf8");
const run = (action: "compare" | "refresh" | "scheduled") =>
	sync.run({ action });
const enable = () =>
	sync.run({
		action: "enable",
		review: status.report?.id ?? "",
		selection: ["work"],
	});
beforeEach(async () => {
	root = await mkdtemp(join(tmpdir(), "gs-file-link-"));
	a = join(root, "A");
	b = join(root, "B");
	for (const dir of [a, b]) await mkdir(join(dir, "work"), { recursive: true });
	calls.length = 0;
	signal = 0;
	interrupt = false;
	const target = await bindRoot("desktop", b);
	remote = new FolderReplica(
		target,
		join(root, "desktop-state"),
		() => signal++,
	);
	config = newConfig(
		await bindRoot("laptop", a),
		randomUUID(),
		randomUUID(),
		target.id,
	);
	sync = start();
});
afterEach(async () => {
	sync.close();
	await remote.close();
	if (root.startsWith(join(tmpdir(), "gs-file-link-")))
		await rm(root, { recursive: true, force: true });
});
test("read-only preview, explicit selection, copies both ways and no repeat writes", async () => {
	await save(a, "from-a", "a");
	await save(b, "from-b", "b");
	await save(b, ".env", "private");
	await writeFile(join(a, "unselected.md"), "outside scope");
	await run("compare");
	expect(calls.some((c) => c.type === "write")).toBe(false);
	expect(status.state).toBe("review");
	expect(status.report?.scopes.every((row) => !row.selected)).toBe(true);
	expect(await readdir(join(a, "work"))).toEqual(["from-a"]);
	await enable();
	expect(status.state).toBe("ready");
	expect(await read(a, "from-b")).toBe("b");
	expect(await read(b, "from-a")).toBe("a");
	expect(status.report?.equal).toBe(2);
	await expect(read(a, ".env")).rejects.toThrow();
	await expect(readFile(join(b, "unselected.md"))).rejects.toThrow();
	calls.length = 0;
	await run("scheduled");
	expect(calls.some((c) => c.type === "read" || c.type === "write")).toBe(
		false,
	);
	expect(status.report?.equal).toBe(2);
});
test("offline edits survive restart, conflict choice preserves prior content, missing files held", async () => {
	for (const dir of [a, b]) {
		await save(dir, "code", "old");
		await save(dir, "deleted", "held");
	}
	await run("compare");
	await enable();
	sync.close();
	await save(a, "code", "laptop");
	await save(b, "code", "desktop");
	await unlink(join(a, "work", "deleted"));
	sync = start();
	await run("scheduled");
	expect(status.report?.conflict).toBe(1);
	const id = status.report?.id ?? "";
	expect(await sync.preview(id, "work/code")).toEqual({
		laptop: "laptop",
		desktop: "desktop",
	});
	await expect(sync.preview(id, "../work/code")).rejects.toThrow();
	await expect(sync.preview(id, "work/deleted")).rejects.toThrow();
	await expect(sync.preview("stale", "work/code")).rejects.toThrow();
	expect(status.report?.missing).toBe(1);
	expect(await read(b, "code")).toBe("desktop");
	await sync.run({
		action: "resolve",
		source: "desktop",
		path: "work/code",
		review: status.report?.id ?? "",
	});
	expect(await read(a, "code")).toBe("desktop");
	await expect(read(a, "deleted")).rejects.toThrow();
	await sync.run({
		action: "resolve",
		source: "desktop",
		path: "work/deleted",
		review: status.report?.id ?? "",
	});
	expect(await read(a, "deleted")).toBe("held");
	await save(a, "code", "laptop again");
	await run("refresh");
	expect(await read(b, "code")).toBe("laptop again");
});
test("a new simultaneous save invalidates an old review", async () => {
	await save(a, "1", "a");
	await save(b, "1", "b");
	await run("compare");
	const old = status.report?.id ?? "";
	await save(a, "1", "new");
	await run("refresh");
	await sync.run({ action: "enable", review: old, selection: ["work"] });
	expect(config.enabled).toBe(false);
	expect(status.state).toBe("review");
	expect(calls.some((x) => x.type === "write")).toBe(false);
});
test("disconnect after publishing never blindly replays an old mutation", async () => {
	await save(a, "task", "once");
	await run("compare");
	interrupt = true;
	await enable();
	expect(await read(b, "task")).toBe("once");
	expect(status.state).toBe("error");
	calls.length = 0;
	sync.close();
	sync = start();
	await run("scheduled");
	expect(calls.some((x) => x.type === "write")).toBe(false);
	expect(status.report?.equal).toBe(1);
});
test("copying several new files into a new nested folder works on one pass", async () => {
	await mkdir(join(a, "work", "nested", "deep"), { recursive: true });
	for (let i = 0; i < 7; i++) await save(a, `nested/deep/${i}`, `text${i}`);
	await run("compare");
	await enable();
	expect(status.report?.errors).toBe(0);
	expect(status.report?.equal).toBe(7);
});
test("a denied parent is never traversed or reinstated", async () => {
	await mkdir(join(b, "work", "notes"));
	await mkdir(join(a, "work", "notes"));
	await save(a, "notes/one", "data");
	await save(b, ".gatedspaceignore", "notes/\n");
	for (const dir of [a, b]) await save(dir, "eligible", "unchanged");
	await run("compare");
	await enable();
	expect(calls.some((x) => x.type === "write")).toBe(false);
	expect(status.report?.excluded).toBe(1);
});
test("a workspace containing only ignored items cannot be selected", async () => {
	await save(a, "blocked", "data");
	await save(b, ".gatedspaceignore", "blocked\n");
	await run("compare");
	expect(status.report?.excluded).toBe(1);
	await expect(enable()).rejects.toThrow();
	expect(config.enabled).toBe(false);
	expect(calls.some((x) => x.type === "write")).toBe(false);
});
