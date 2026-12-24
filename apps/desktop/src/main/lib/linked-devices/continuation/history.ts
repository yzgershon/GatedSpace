import { createHash, randomUUID } from "node:crypto";
import {
	type FileHandle,
	link,
	lstat,
	mkdir,
	open,
	realpath,
	unlink,
} from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { promisify, TextDecoder } from "node:util";
import { deflateRaw, inflateRaw } from "node:zlib";
import { digestSchema } from "@superset/shared/continuity";
import { z } from "zod";

// Bound each message independently. The long-lived Codex pane that motivated
// this path is already several GiB. Do not buffer a session in Electron's heap
// or copy a provider's live SQLite projection between computers.
export const historyLimit = 16 * 1024 ** 3;
export const historyChunk = 2 * 1024 ** 2;
const lineLimit = 96 * 1024 ** 2;
const compress = promisify(deflateRaw);
const expand = promisify(inflateRaw);
const block = z.number().int().min(0).max(historyLimit);
export const piece = z
	.object({
		offset: block,
		data: z
			.string()
			.min(1)
			.max(3 * 1024 ** 2),
		compressed: z.boolean(),
		final: digestSchema.optional(),
	})
	.strict();
export type Piece = z.infer<typeof piece>;
export interface Segment {
	path: string;
	start: number;
	end: number;
	version: string;
}
export interface HistoryInput {
	bytes: number;
	pull: (offset: number) => Promise<Buffer>;
	check: () => Promise<void>;
	close: () => Promise<void>;
}
export interface HistoryOutput {
	push: (bytes: Buffer) => Promise<void>;
	finish: () => Promise<void>;
	abort: () => Promise<void>;
}

export function bufferSource(
	data: Buffer,
	check: () => Promise<void>,
): HistoryInput {
	return {
		bytes: data.length,
		pull: async (at) => data.subarray(at, at + historyChunk),
		check,
		close: async () => {},
	};
}

export class HistoryReader {
	private offset = 0;
	private hash = createHash("sha256");
	constructor(readonly source: HistoryInput) {}
	async next(offset: number): Promise<Piece> {
		if (offset !== this.offset || offset >= this.source.bytes)
			throw new Error("Conversation transfer is out of sequence.");
		const data = await this.source.pull(offset);
		if (data.length !== Math.min(this.source.bytes - offset, historyChunk))
			throw new Error("The saved conversation is incomplete.");
		const zipped = await compress(data, { level: 1 });
		const compressed = zipped.length < data.length;
		this.offset += data.length;
		this.hash.update(data);
		const final =
			this.offset === this.source.bytes ? this.hash.digest("hex") : undefined;
		if (final) await this.source.check();
		return {
			offset,
			data: (compressed ? zipped : data).toString("base64"),
			compressed,
			final,
		};
	}
}
export class HistoryWriter {
	private offset = 0;
	private hash = createHash("sha256");
	constructor(
		readonly destination: HistoryOutput,
		private bytes: number,
	) {}
	async accept(raw: unknown) {
		const item = piece.parse(raw);
		if (this.offset !== item.offset || this.offset >= this.bytes)
			throw new Error("Unexpected history offset.");
		const size = Math.min(historyChunk, this.bytes - this.offset);
		const buffer = Buffer.from(item.data, "base64");
		const data = item.compressed
			? await expand(buffer, { maxOutputLength: size })
			: buffer;
		if (data.length !== size) throw new Error("Incomplete history packet.");
		this.hash.update(data);
		const next = this.offset + size;
		if (
			next === this.bytes
				? this.hash.digest("hex") !== item.final
				: !!item.final
		)
			throw new Error("History verification failed.");
		await this.destination.push(data);
		this.offset = next;
		return next;
	}
	async finish() {
		if (this.offset !== this.bytes) throw new Error("History is incomplete.");
		await this.destination.finish();
	}
}

const metaSchema = z.object({
	type: z.literal("session_meta"),
	payload: z.object({
		id: z.uuid().optional(),
		session_id: z.uuid().optional(),
		history_mode: z.enum(["legacy", "paginated"]).optional(),
		cwd: z.string(),
		history_base: z
			.object({
				thread_id: z.uuid(),
				end_ordinal_exclusive: z.number().int().positive(),
				end_byte_offset: block.positive(),
			})
			.nullish(),
	}),
});
function moved() {
	return new Error(
		"The saved conversation changed. Wait until it is idle and try again.",
	);
}
function signature(s: {
	dev: bigint;
	ino: bigint;
	mtimeNs: bigint;
	size: bigint;
}) {
	return [s.dev, s.ino, s.mtimeNs, s.size].join(":");
}
async function readAt(file: FileHandle, position: number, size: number) {
	const data = Buffer.allocUnsafe(size);
	let have = 0;
	while (have < size) {
		const n = await file.read(data, have, size - have, position + have);
		if (n.bytesRead === 0) throw moved();
		have += n.bytesRead;
	}
	return data;
}

async function lineAt(file: FileHandle, end: number, last = false) {
	const chunks: Buffer[] = [];
	let count = 0;
	while (count < end && count < lineLimit) {
		const size = Math.min(64 * 1024, end - count);
		const buffer = await readAt(file, last ? end - count - size : count, size);
		if (last && count === 0 && buffer.at(-1) !== 10) throw moved();
		const stop = last
			? buffer.lastIndexOf(10, count === 0 ? size - 2 : size - 1)
			: buffer.indexOf(10);
		if (last) chunks.unshift(buffer.subarray(stop + 1));
		else chunks.push(stop < 0 ? buffer : buffer.subarray(0, stop + 1));
		count += size;
		if (stop >= 0 || (last && count === end)) {
			const line = Buffer.concat(chunks);
			return { record: JSON.parse(line.toString("utf8")), bytes: line.length };
		}
	}
	throw new Error("Unsupported or incomplete transcript header.");
}

export async function transcriptSource(options: {
	file: string;
	provider: "codex" | "claude";
	id: string;
	cwd: string;
	parent: (id: string) => string | null;
}): Promise<HistoryInput> {
	const segments: Segment[] = [];
	const files = new Set<string>();
	const visit = async (
		path: string,
		id: string,
		until?: { end_byte_offset: number; end_ordinal_exclusive: number },
	) => {
		const canonical = await realpath(path);
		const stat = await lstat(path, { bigint: true });
		if (
			!stat.isFile() ||
			stat.nlink !== 1n ||
			stat.isSymbolicLink() ||
			relative(path, canonical) ||
			files.has(canonical) ||
			files.size >= 64
		)
			throw new Error("This conversation has linked or unsupported history.");
		files.add(canonical);
		const end = until?.end_byte_offset ?? Number(stat.size);
		if (!end || end > historyLimit || end > stat.size)
			throw new Error(
				"History size exceeds the transfer limit or is incomplete.",
			);
		const version = signature(stat);
		const handle = await open(path, "r");
		try {
			if (signature(await handle.stat({ bigint: true })) !== version)
				throw moved();
			if ((await readAt(handle, end - 1, 1))[0] !== 10) throw moved();
			let start = 0;
			if (options.provider === "codex") {
				const first = await lineAt(handle, end);
				const { payload } = metaSchema.parse(first.record);
				if (
					(payload.id ?? payload.session_id) !== id ||
					(!until && relative(resolve(payload.cwd), resolve(options.cwd)))
				)
					throw new Error(
						"The saved thread does not belong to this workspace.",
					);
				if (until) {
					const last = await lineAt(handle, end, true);
					if (last.record.ordinal !== until.end_ordinal_exclusive - 1)
						throw moved();
				}
				start = first.bytes;
				if (!until) segments.push({ path, start: 0, end: start, version });
				if (payload.history_base) {
					const parent = options.parent(payload.history_base.thread_id);
					if (!parent)
						throw new Error(
							"An earlier part of this fork is missing. The source is unchanged.",
						);
					await visit(
						parent,
						payload.history_base.thread_id,
						payload.history_base,
					);
				}
			}
			if (start < end) segments.push({ path, start, end, version });
		} finally {
			await handle.close();
		}
	};
	await visit(options.file, options.id);
	const bytes = segments.reduce((sum, f) => sum + f.end - f.start, 0);
	if (bytes > historyLimit)
		throw new Error("Combined history exceeds the transfer limit.");
	const check = async () => {
		for (const part of segments)
			if (signature(await lstat(part.path, { bigint: true })) !== part.version)
				throw moved();
	};
	return {
		bytes,
		check,
		close: async () => {},
		async pull(offset) {
			let cursor = 0;
			const chunks: Buffer[] = [];
			let remaining = Math.min(historyChunk, bytes - offset);
			for (const item of segments) {
				const length = item.end - item.start;
				if (cursor + length > offset) {
					const start = item.start + offset - cursor;
					const size = Math.min(item.end - start, remaining);
					const handle = await open(item.path, "r");
					try {
						if (signature(await handle.stat({ bigint: true })) !== item.version)
							throw moved();
						chunks.push(await readAt(handle, start, size));
					} finally {
						await handle.close();
					}
					remaining -= size;
					offset += size;
					if (!remaining) break;
				}
				cursor += length;
			}
			return chunks.length === 1 ? chunks[0] : Buffer.concat(chunks);
		},
	};
}

type Row = Record<string, unknown>;
function object(value: unknown): value is Row {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}
export interface RewriteOptions {
	provider: "codex" | "claude";
	sourceId: string;
	id: string;
	cwd: string;
	destination: string;
	published?: (mode: "paginated" | "legacy") => void;
}

/** Rewrite provider-owned envelope fields only. A path or a JSON example
 * inside an actual user message is conversation history and must stay intact. */
function rewrite(row: Row, options: RewriteOptions, ordinal: number) {
	const { id, cwd, sourceId } = options;
	if (options.provider === "claude") {
		if (row.sessionId) row.sessionId = id;
		if (row.cwd) row.cwd = cwd;
		return row.type === "user" && object(row.message);
	}
	if (typeof row.type !== "string" || !object(row.payload))
		throw new Error("Unsupported Codex record.");
	const p = row.payload;
	if (!ordinal) {
		const first = metaSchema.parse(row);
		if ((first.payload.id ?? first.payload.session_id) !== sourceId)
			throw new Error("Wrong conversation identity.");
		options.published?.(first.payload.history_mode ?? "legacy");
		delete p.history_base;
		delete p.forked_from_id;
		delete p.forked_from_ordinal_exclusive;
		p.id = id;
		p.session_id = id;
		// Modern rollouts store item_completed events. Converting those to
		// legacy replay returns an empty pane. Preserve the native history mode.
	} else if (row.type === "session_meta")
		throw new Error("Unexpected second conversation.");
	if (row.type === "session_meta" || row.type === "turn_context") {
		p.cwd = cwd;
		p.runtime_workspace_roots = [cwd];
		if (p.workspace_roots) p.workspace_roots = [cwd];
	}
	if (p.thread_id === sourceId || (row.type === "event_msg" && p.thread_id))
		p.thread_id = id;
	if (p.session_id === sourceId) p.session_id = id;
	// Never ask the receiving computer to read a file named by a remote transcript.
	if (p.type === "user_message") delete p.local_images;
	if (
		p.type === "item_completed" &&
		object(p.item) &&
		p.item.type === "UserMessage" &&
		Array.isArray(p.item.content)
	) {
		p.item.content = p.item.content.map((entry) =>
			object(entry) &&
			["local_image", "localImage", "LocalImage"].includes(String(entry.type))
				? {
						type: "text",
						text: "[Image on original computer]",
						text_elements: [],
					}
				: entry,
		);
	}
	if (p.type === "thread_settings_applied" && object(p.thread_settings)) {
		p.thread_settings.cwd = cwd;
		p.thread_settings.runtime_workspace_roots = [cwd];
	}
	row.ordinal = ordinal;
	return (
		(row.type === "event_msg" &&
			(p.type === "user_message" ||
				(p.type === "item_completed" &&
					object(p.item) &&
					p.item.type === "UserMessage"))) ||
		(row.type === "response_item" && p.type === "message" && p.role === "user")
	);
}

export async function transcriptSink(
	options: RewriteOptions,
): Promise<HistoryOutput> {
	const folder = dirname(options.destination);
	await mkdir(folder, { recursive: true, mode: 0o700 });
	const tmp = join(folder, `.gs-sync-${randomUUID()}.part`);
	const file = await open(tmp, "wx", 0o600);
	let ordinal = 0,
		seenUser = false,
		match = false;
	const decoder = new TextDecoder("utf-8", { fatal: true });
	let pending: Buffer[] = [];
	let length = 0;
	return {
		async push(data) {
			let index = 0;
			const output: string[] = [];
			while (index < data.length) {
				const end = data.indexOf(10, index);
				const piece = data.subarray(index, end === -1 ? data.length : end);
				length += piece.length;
				if (length > lineLimit)
					throw new Error("A single activity is too large to import safely.");
				if (end === -1) {
					pending.push(piece);
					break;
				}
				const line = decoder.decode(
					pending.length ? Buffer.concat([...pending, piece]) : piece,
				);
				pending = [];
				length = 0;
				index = end + 1;
				if (!line.trim()) continue;
				let row: unknown;
				try {
					row = JSON.parse(line);
				} catch {
					throw new Error(
						"Incomplete saved transcript. Nothing was sent to a model.",
					);
				}
				if (!object(row)) throw new Error("Unsupported conversation format.");
				if (row.sessionId === options.sourceId) match = true;
				if (rewrite(row, options, ordinal++)) seenUser = true;
				output.push(`${JSON.stringify(row)}\n`);
			}
			if (output.length) await file.writeFile(output.join(""));
		},
		async finish() {
			if (
				!seenUser ||
				length ||
				!ordinal ||
				(options.provider === "claude" && !match)
			)
				throw new Error("No complete user conversation was found.");
			await file.sync();
			await file.close();
			// Atomic, exclusive publication. No partially written .jsonl is discoverable.
			await link(tmp, options.destination);
			await unlink(tmp);
		},
		async abort() {
			await file.close().catch(() => {});
			await unlink(tmp).catch(() => {});
		},
	};
}
