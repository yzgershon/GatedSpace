import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SessionRef } from "shared/linked-devices";
import {
	continueSession,
	HandoffDesk,
	type Journal,
	type NativeBridge,
	recoverHandoff,
} from "./handoff";
import {
	bufferSource,
	HistoryReader,
	HistoryWriter,
	transcriptSink,
	transcriptSource,
} from "./history";
import { assertCanWrite } from "./write-guard";

const create = (workspaceId: string): SessionRef => ({
	key: `pane-${randomUUID()}`,
	sessionId: randomUUID(),
	provider: "codex",
	title: "Project",
	workspaceId,
});
const line = (row: unknown) => `${JSON.stringify(row)}\n`;
let dir: string;
let desk: HandoffDesk;
let pc: HandoffDesk;
let src: SessionRef;
let deliveries: SessionRef[];
let cache: Journal;
let changed: boolean;
let bridge: NativeBridge;
beforeEach(async () => {
	dir = await mkdtemp(join(tmpdir(), "gs-handoff-"));
	src = create("a");
	deliveries = [];
	changed = false;
	bridge = {
		export: async (source) => ({
			source,
			input: bufferSource(Buffer.from("saved message"), async () => {}),
		}),
		verify: async () => {
			if (changed) throw new Error("new turn");
		},
		import: async (offer) => {
			const buffers: Buffer[] = [];
			return {
				ref: create(offer.workspaceId),
				output: {
					push: async (data) => {
						buffers.push(data);
					},
					abort: async () => {
						buffers.length = 0;
					},
					finish: async () => {
						expect(Buffer.concat(buffers).toString()).toBe("saved message");
					},
				},
				verify: async () => {},
			};
		},
		publish: (ref) => deliveries.push(ref),
	};
	cache = { sent: [], received: [] };
	desk = new HandoffDesk(
		"laptop",
		bridge,
		cache,
		(log) => {
			cache = log;
		},
		() => {},
	);
	pc = new HandoffDesk(
		"desktop",
		bridge,
		{ sent: [], received: [] },
		() => {},
		() => {},
	);
});
afterEach(async () => {
	pc.close();
	desk.close();
	if (dir.startsWith(join(tmpdir(), "gs-handoff-")))
		await rm(dir, { recursive: true, force: true });
});
const move = () => ({
	source: src,
	target: "desktop" as const,
	workspaceId: "b",
	local: (op: unknown) => desk.call(op),
	desktop: (op: unknown) => pc.call(op),
	guard: () => {},
	update: () => {},
});
test("round trip moves write ownership, keeps the source locked on restart and never replays", async () => {
	const delivery = await continueSession(move());
	expect(() => assertCanWrite(src.key)).toThrow();
	expect(deliveries.length).toBe(1);
	expect(delivery.destination.key).not.toBe(src.key);
	desk.close();
	desk = new HandoffDesk(
		"laptop",
		bridge,
		cache,
		() => {},
		() => {},
	);
	expect(() => assertCanWrite(src.key)).toThrow();
	expect(() =>
		assertCanWrite("alias", src.provider, src.sessionId?.toUpperCase()),
	).toThrow();
	assertCanWrite("alias", "claude", src.sessionId);
	assertCanWrite("alias", "codex", randomUUID());
	const back = await continueSession({
		...move(),
		source: delivery.destination,
		workspaceId: "a",
		target: "laptop",
	});
	assertCanWrite(back.destination.key);
	expect(() => assertCanWrite(delivery.destination.key)).toThrow();
	expect(deliveries).toHaveLength(2);
	await expect(continueSession(move())).rejects.toThrow();
	expect(deliveries).toHaveLength(2);
});
test("losing both the commit reply and receipt keeps ownership reserved until verified on reconnect", async () => {
	await expect(
		continueSession({
			...move(),
			desktop: async (op) => {
				const value = await pc.call(op);
				if (op.type === "commit" || op.type === "lookup")
					throw new Error("offline");
				return value;
			},
		}),
	).rejects.toThrow("Reconnect");
	expect(deliveries).toHaveLength(1);
	expect(cache.pending).toBeDefined();
	expect(() => assertCanWrite(src.key)).toThrow();
	desk.close();
	desk = new HandoffDesk(
		"laptop",
		bridge,
		cache,
		(log) => {
			cache = log;
		},
		() => {},
	);
	await recoverHandoff(move().local, move().desktop);
	await recoverHandoff(move().local, move().desktop);
	expect(cache.pending).toBeUndefined();
	expect(cache.sent).toHaveLength(1);
	expect(deliveries).toHaveLength(1);
	expect(() => assertCanWrite(src.key)).toThrow();
});
test("failed preflight, changed source and interrupted send never retire the original", async () => {
	changed = true;
	await expect(continueSession(move())).rejects.toThrow("new turn");
	changed = false;
	assertCanWrite(src.key);
	await expect(
		continueSession({
			...move(),
			desktop: async (op) => {
				if (op.type === "append") throw new Error("offline");
				return await pc.call(op);
			},
		}),
	).rejects.toThrow("offline");
	assertCanWrite(src.key);
	expect(deliveries.length).toBe(0);
	await continueSession(move());
});
test("tampered history and out of order packets fail before publication", async () => {
	const reader = new HistoryReader(
		bufferSource(Buffer.from("hello".repeat(800000)), async () => {}),
	);
	const writer = new HistoryWriter(
		{ push: async () => {}, finish: async () => {}, abort: async () => {} },
		reader.source.bytes,
	);
	const first = await reader.next(0);
	await expect(writer.accept({ ...first, offset: 123 })).rejects.toThrow();
	const offset = await writer.accept(first);
	await expect(writer.accept(first)).rejects.toThrow();
	await expect(writer.finish()).rejects.toThrow();
	await expect(
		writer.accept({ ...(await reader.next(offset)), final: "0".repeat(64) }),
	).rejects.toThrow("verification");
});
test("a paginated fork includes the verified parent prefix once, never the parent's later messages", async () => {
	const file = join(dir, "current.jsonl"),
		parent = join(dir, "parent.jsonl"),
		destination = join(dir, "result.jsonl");
	const id = randomUUID(),
		other = randomUUID(),
		target = randomUUID();
	const header = (id: string, history_base?: unknown) =>
		line({
			type: "session_meta",
			payload: { cwd: dir, id, history_mode: "paginated", history_base },
		});
	const user = (text: string, ordinal: number) =>
		line({
			ordinal,
			type: "event_msg",
			payload: {
				type: "item_completed",
				item: { type: "UserMessage", content: [{ type: "text", text }] },
			},
		});
	const prefix = header(other) + user("parent", 1);
	await writeFile(parent, prefix + user("unrelated later edit", 2));
	await writeFile(
		file,
		header(id, {
			thread_id: other,
			end_byte_offset: Buffer.byteLength(prefix),
			end_ordinal_exclusive: 2,
		}) + user("child", 2),
	);
	const source = await transcriptSource({
		file,
		id,
		provider: "codex",
		cwd: dir,
		parent: (key) => (key === other ? parent : null),
	});
	const sink = await transcriptSink({
		provider: "codex",
		sourceId: id,
		id: target,
		destination,
		cwd: dir,
	});
	const reader = new HistoryReader(source),
		writer = new HistoryWriter(sink, source.bytes);
	await writer.accept(await reader.next(0));
	await writer.finish();
	const text = await readFile(destination, "utf8");
	expect(text).toContain("paginated");
	expect(text).toContain(target);
	expect(text).toContain("parent");
	expect(text).toContain("child");
	expect(text).not.toContain("unrelated later edit");
	expect(text).not.toContain("history_base");
	await writeFile(parent, "edit");
	await expect(source.check()).rejects.toThrow();
});
test("Claude restores human text, rebinds metadata and rejects a blank chat or occupied destination", async () => {
	const id = randomUUID(),
		target = randomUUID();
	const destination = join(dir, "claude.jsonl");
	const create = () =>
		transcriptSink({
			sourceId: id,
			id: target,
			provider: "claude",
			cwd: dir,
			destination,
		});
	const data = Buffer.from(
		line({
			sessionId: id,
			cwd: "old",
			type: "user",
			message: { role: "user", content: `keep this ${id} 😃` },
		}),
	);
	const sink = await create();
	const split = data.indexOf("😃") + 2;
	await sink.push(data.subarray(0, split));
	await sink.push(data.subarray(split));
	await sink.finish();
	const original = await readFile(destination, "utf8");
	const imported = JSON.parse(original);
	expect(imported.message.content).toBe(`keep this ${id} 😃`);
	expect(imported.sessionId).toBe(target);
	expect(imported.cwd).toBe(dir);
	const second = await create();
	await second.push(data);
	await expect(second.finish()).rejects.toThrow();
	await second.abort();
	const empty = await create();
	await expect(empty.finish()).rejects.toThrow();
	await empty.abort();
	expect(await readFile(destination, "utf8")).toEqual(original);
});
