import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { maxEntries } from "./file-policy";
import {
	FileReceiver,
	readPacket,
	readVerified,
	writePacket,
} from "./file-transfer";
import { type Binding, WorkspaceTree } from "./files";
import {
	addEntry,
	type Difference,
	emptyInventory,
	type FileInfo,
	type Inventory,
	lower,
	pageSize,
	relativeName,
	type ScanPage,
	scanPage,
	scopeOf,
} from "./plan";

const pageStart = z.number().int().min(0).max(maxEntries);
const operations = z.discriminatedUnion("type", [
	z
		.object({
			type: z.literal("compare"),
			base: z.uuid().nullable(),
			force: z.boolean(),
		})
		.strict(),
	z
		.object({ type: z.literal("page"), id: z.uuid(), offset: pageStart })
		.strict(),
	z
		.object({
			type: z.literal("filter"),
			id: z.uuid(),
			paths: z.array(relativeName).max(pageSize),
		})
		.strict(),
	z
		.object({ type: z.literal("read"), id: z.uuid(), request: readPacket })
		.strict(),
	z
		.object({ type: z.literal("write"), id: z.uuid(), request: writePacket })
		.strict(),
]);
export type FolderOp = z.infer<typeof operations>;
export const folderEnvelope = z
	.object({ grant: z.uuid(), request: operations })
	.strict();
export type FolderCall = (operation: FolderOp) => Promise<unknown>;
interface Snapshot {
	id: string;
	tree: Inventory;
	policy: string;
	ignored: Map<string, boolean>;
}
interface Batch extends Snapshot {
	base: string | null;
	entries: FileInfo[];
	blocked: string[];
	removed: string[];
}
function makeBatch(
	id: string,
	tree: Inventory,
	policy: string,
	prior?: Snapshot,
): Batch {
	const entries: FileInfo[] = [];
	const blocked: string[] = [];
	const removed: string[] = [];
	for (const [key, file] of tree.files) {
		const before = prior?.tree.files.get(key);
		if (!before || before.path !== file.path || before.hash !== file.hash)
			entries.push(file);
	}
	for (const key of tree.blocked)
		if (!prior?.tree.blocked.has(key)) blocked.push(key);
	if (prior) {
		for (const key of prior.tree.files.keys())
			if (!tree.files.has(key)) removed.push(key);
		for (const key of prior.tree.blocked)
			if (!tree.blocked.has(key)) removed.push(key);
	}
	return {
		id,
		base: prior?.id ?? null,
		tree,
		entries,
		blocked,
		removed,
		policy,
		ignored: new Map(),
	};
}
function unavailable() {
	return new Error("Folder comparison expired. Reconnect and compare again.");
}

/** An endpoint is bound to one approved physical folder on one pairing.
 * The peer never supplies an absolute path, a deletion, or a backup path. */
export class FolderReplica {
	private index: WorkspaceTree;
	private receiver: FileReceiver;
	private latest?: Batch;
	private running?: { id: string; done: Promise<void>; error?: Error };
	private closed = false;
	constructor(root: Binding, storage: string, changed: () => void) {
		this.index = new WorkspaceTree(root, changed);
		this.receiver = new FileReceiver(root, storage);
	}
	async close() {
		this.closed = true;
		this.index.close();
		this.latest = undefined;
		await this.receiver.close();
	}
	async call(raw: unknown, authorize: () => void) {
		const op = operations.parse(raw);
		const guard = () => {
			authorize();
			if (this.closed) throw unavailable();
		};
		guard();
		if (op.type === "compare") {
			if (this.running && !this.running.error)
				throw new Error("A comparison is already in progress.");
			const id = randomUUID();
			const prior = this.latest?.id === op.base ? this.latest : undefined;
			const current: { id: string; done: Promise<void>; error?: Error } = {
				id,
				done: Promise.resolve(),
			};
			this.running = current;
			current.done = this.index
				.scan(guard, op.force)
				.then((tree) => {
					guard();
					this.latest = makeBatch(id, tree, this.index.policyId, prior);
					this.running = undefined;
				})
				.catch(() => {
					current.error = new Error(
						"Could not compare the desktop folder. Check its permissions, names, and ignore files.",
					);
				});
			return { id };
		}
		if (op.type === "page" && op.id === this.running?.id) {
			const active = this.running;
			const controller = new AbortController();
			try {
				await Promise.race([
					active.done,
					delay(15_000, null, { signal: controller.signal }),
				]);
			} finally {
				controller.abort();
			}
			guard();
			if (active.error) throw active.error;
			if (this.running === active) return { waiting: true };
		}
		const batch = this.latest;
		if (!batch || batch.id !== op.id || this.running) throw unavailable();
		if (op.type === "page") {
			const { offset } = op;
			const { tree, entries, blocked, removed, base } = batch;
			return {
				id: batch.id,
				offset,
				base,
				policy: batch.policy,
				count: Math.max(entries.length, blocked.length, removed.length),
				entries: entries.slice(offset, offset + pageSize),
				blocked: blocked.slice(offset, offset + pageSize),
				removed: removed.slice(offset, offset + pageSize),
				overlaps: offset === 0 ? [...tree.overlaps] : [],
				excluded: tree.excluded,
				errors: tree.errors,
			} satisfies ScanPage;
		}
		if (op.type === "filter")
			return op.paths.map((path) => this.index.excludesIncoming(path));
		const { file } = op.request;
		const key = lower(file.path);
		const record = batch.tree.files.get(key);
		if (
			batch.tree.blocked.has(key) ||
			batch.tree.overlaps.has(scopeOf(key)) ||
			(record && record.path !== file.path)
		)
			throw unavailable();
		const bound = () => {
			guard();
			if (this.latest !== batch || this.running) throw unavailable();
		};
		if (op.type === "read") {
			if (record?.hash !== file.hash) throw unavailable();
			return readVerified(this.index, op.request, bound);
		}
		if ((record?.hash ?? null) !== op.request.expected) throw unavailable();
		const result = await this.receiver.accept(op.request, bound);
		if (result.offset === file.bytes) this.index.invalidate(file.path);
		return result;
	}
}

export async function compareReplica(
	call: FolderCall,
	guard: () => void,
	prior?: Snapshot,
	force = false,
): Promise<Snapshot> {
	guard();
	const { id } = z
		.object({ id: z.uuid() })
		.parse(await call({ type: "compare", base: prior?.id ?? null, force }));
	let tree: Inventory | undefined;
	let policy = "";
	let offset = 0;
	let total: number | undefined;
	const deadline = Date.now() + 30 * 60_000;
	const removals: string[] = [];
	do {
		guard();
		if (Date.now() > deadline)
			throw new Error(
				"The folder comparison timed out. Try a smaller workspace.",
			);
		const response = await call({ type: "page", id, offset });
		if (z.object({ waiting: z.literal(true) }).safeParse(response).success)
			continue;
		const page = scanPage.parse(response);
		if (
			page.offset !== offset ||
			id !== page.id ||
			(page.base && page.base !== prior?.id) ||
			(total !== undefined && total !== page.count)
		)
			throw unavailable();
		if (!tree) {
			policy = page.policy;
			tree =
				page.base && prior
					? {
							...prior.tree,
							files: new Map(prior.tree.files),
							blocked: new Set(prior.tree.blocked),
						}
					: emptyInventory();
			tree.errors = page.errors;
			tree.excluded = page.excluded;
			tree.overlaps = new Set(page.overlaps.map(lower));
			total = page.count;
		}
		if (
			Math.max(
				page.entries.length,
				page.blocked.length,
				page.removed.length,
			) !== Math.min(pageSize, page.count - offset)
		)
			throw unavailable();
		for (const file of page.entries) {
			const key = lower(file.path);
			if (page.base) tree.files.delete(key);
			tree.blocked.delete(key);
			addEntry(tree, file);
		}
		for (const path of page.blocked) {
			tree.files.delete(lower(path));
			tree.blocked.add(lower(path));
		}
		removals.push(...page.removed);
		offset += pageSize;
	} while (total === undefined || offset < total);
	if (!tree) throw unavailable();
	// A path may have transitioned from regular to excluded or vice versa.
	for (const key of removals) {
		if (prior?.tree.files.has(key)) tree.files.delete(key);
		if (prior?.tree.blocked.has(key)) tree.blocked.delete(key);
	}
	if (tree.files.size + tree.blocked.size > maxEntries) throw unavailable();
	return {
		id,
		tree,
		policy,
		ignored:
			prior?.policy === policy && prior.ignored.size <= maxEntries
				? prior.ignored
				: new Map(),
	};
}

export async function filterIncoming(
	items: Difference[],
	to: "laptop" | "desktop",
	snapshot: Snapshot,
	call: FolderCall,
	guard: () => void,
) {
	const pending: Difference[] = [];
	for (const item of items) {
		if (item[to] || item.action === "excluded") continue;
		const known = snapshot.ignored.get(item.path);
		if (known === undefined) pending.push(item);
		else if (known) item.action = "excluded";
	}
	for (let offset = 0; offset < pending.length; offset += pageSize) {
		guard();
		const batch = pending.slice(offset, offset + pageSize);
		const flags = z
			.array(z.boolean())
			.length(batch.length)
			.parse(
				await call({
					type: "filter",
					id: snapshot.id,
					paths: batch.map((i) => i.path),
				}),
			);
		guard();
		for (const [i, item] of batch.entries()) {
			const denied = flags[i] === true;
			snapshot.ignored.set(item.path, denied);
			if (denied) item.action = "excluded";
		}
	}
}
