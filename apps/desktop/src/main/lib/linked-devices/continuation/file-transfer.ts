import { randomUUID } from "node:crypto";
import { link, mkdir, open, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { digestSchema } from "@superset/shared/continuity";
import { z } from "zod";
import { FileDigest, maxFileBytes, packetBytes } from "./file-policy";
import {
	approvedPath,
	type Binding,
	fingerprint,
	maybeStat,
	type WorkspaceTree,
} from "./files";
import { type FileInfo, fileInfo } from "./plan";

export const packet = z
	.object({
		offset: z.number().int().min(0).max(maxFileBytes),
		data: z.string().max(4 * Math.ceil(packetBytes / 3)),
	})
	.strict();
export const readPacket = z
	.object({ file: fileInfo, offset: packet.shape.offset })
	.strict();
export const writePacket = readPacket
	.extend({
		id: z.uuid(),
		expected: digestSchema.nullable(),
		data: packet.shape.data,
	})
	.strict();
type Write = z.infer<typeof writePacket>;

function mismatch() {
	return new Error(
		"A file changed during sync. Compare again before replacing it.",
	);
}
export async function readVerified(
	tree: WorkspaceTree,
	request: z.infer<typeof readPacket>,
	guard: () => void,
) {
	const { file, offset } = request;
	const { absolute, meta } = await approvedPath(tree.root, file.path);
	if (
		!meta ||
		!tree.canRead(file, meta) ||
		Number(meta.size) !== file.bytes ||
		offset > file.bytes
	)
		throw mismatch();
	const handle = await open(absolute, "r");
	try {
		const check = async () => {
			const state = await handle.stat({ bigint: true });
			if (
				meta.ino !== state.ino ||
				meta.dev !== state.dev ||
				meta.size !== state.size ||
				meta.ctimeNs !== state.ctimeNs ||
				state.nlink !== 1n
			)
				throw mismatch();
		};
		await check();
		const size = Math.min(packetBytes, file.bytes - offset);
		const data = Buffer.allocUnsafe(size);
		let used = 0;
		while (used < size) {
			const { bytesRead } = await handle.read(
				data,
				used,
				size - used,
				offset + used,
			);
			if (!bytesRead) throw mismatch();
			used += bytesRead;
		}
		await check();
		guard();
		return { offset, data: data.toString("base64") };
	} finally {
		await handle.close();
	}
}

interface Stage {
	path: string;
	file: FileInfo;
	expected: string | null;
	offset: number;
	digest: FileDigest;
	touched: number;
}
/**
 * Only an exact (path, hash, expected hash) can be published. Stream into
 * private space, move the previous inode to a recoverable version and create
 * the replacement exclusively. Never overwrite a concurrent save or unlink
 * a user's path, even on rollback. The store and workspace share a volume.
 */
export class FileReceiver {
	private stages = new Map<string, Stage>();
	private busy = new Set<string>();
	constructor(
		private root: Binding,
		private store: string,
	) {}
	private async publish(stage: Stage, guard: () => void) {
		const { file, expected } = stage;
		const hashes = stage.digest.finish();
		if (!hashes || hashes.hash !== file.hash || hashes.content !== file.content)
			throw mismatch();
		guard();
		const { absolute, meta } = await approvedPath(this.root, file.path, true);
		if (meta) {
			if (
				!expected ||
				(await fingerprint(absolute, file.path, meta))?.hash !== expected
			)
				throw mismatch();
		} else if (expected) throw mismatch();
		let previous: string | undefined;
		try {
			if (expected) {
				const directory = join(this.store, "versions", randomUUID());
				await mkdir(directory, { recursive: true, mode: 0o700 });
				const backup = join(directory, "original");
				await writeFile(
					join(directory, "file.json"),
					JSON.stringify({
						workspace: this.root.id,
						path: file.path,
						hash: expected,
						replacedBy: file.hash,
						at: Date.now(),
					}),
					{ flag: "wx", mode: 0o600 },
				);
				await approvedPath(this.root, file.path);
				guard();
				await rename(absolute, backup);
				previous = backup;
				if ((await fingerprint(previous, file.path))?.hash !== expected)
					throw mismatch();
			}
			const checked = await approvedPath(this.root, file.path);
			if (checked.meta) throw mismatch();
			guard();
			await link(stage.path, absolute);
		} catch (error) {
			if (previous) {
				try {
					const checked = await approvedPath(this.root, file.path);
					if (checked.meta) throw mismatch();
					await link(previous, checked.absolute);
					// Only remove our private backup link once the old inode is restored.
					await unlink(previous);
				} catch {
					throw new Error(
						"Another edit was saved. The previous file is in Sync versions.",
					);
				}
			}
			throw error;
		}
	}
	private async discard(id: string) {
		const stage = this.stages.get(id);
		if (stage) {
			this.stages.delete(id);
			await unlink(stage.path).catch(() => {});
		}
	}
	async close() {
		for (const [id, stage] of this.stages)
			if (!this.busy.has(stage.file.path)) await this.discard(id);
	}
	async accept(r: Write, guard: () => void) {
		const { file, expected, id, offset } = r;
		if (this.busy.has(file.path)) throw mismatch();
		this.busy.add(file.path);
		try {
			guard();
			const data = Buffer.from(r.data, "base64");
			if (
				data.toString("base64") !== r.data ||
				data.length !== Math.min(packetBytes, file.bytes - offset)
			)
				throw mismatch();
			if (!offset) {
				for (const [key, stage] of this.stages)
					if (
						!this.busy.has(stage.file.path) &&
						stage.touched < Date.now() - 120_000
					)
						await this.discard(key);
				if (this.stages.has(id) || this.stages.size >= 12)
					throw new Error("Finish the pending transfers first.");
				await mkdir(this.store, { recursive: true, mode: 0o700 });
				const path = join(this.store, `${randomUUID()}.part`);
				await writeFile(path, data, { flag: "wx", mode: 0o600 });
				this.stages.set(id, {
					path,
					file,
					expected,
					offset: 0,
					digest: new FileDigest(),
					touched: Date.now(),
				});
			}
			const stage = this.stages.get(id);
			if (
				!stage ||
				stage.file.path !== file.path ||
				stage.expected !== expected ||
				stage.file.hash !== file.hash ||
				stage.file.bytes !== file.bytes ||
				stage.offset !== offset
			)
				throw mismatch();
			if (offset) {
				const state = await maybeStat(stage.path);
				if (
					!state?.isFile() ||
					state.nlink !== 1n ||
					Number(state.size) !== offset
				)
					throw mismatch();
				await writeFile(stage.path, data, { flag: "a" });
			}
			guard();
			stage.digest.update(data);
			stage.touched = Date.now();
			stage.offset += data.length;
			if (stage.offset === file.bytes) {
				await this.publish(stage, guard);
				await this.discard(id);
			}
			return { offset: stage.offset };
		} catch (error) {
			await this.discard(id);
			throw error;
		} finally {
			this.busy.delete(file.path);
		}
	}
}

export async function copyFileParts(
	file: FileInfo,
	expected: string | null,
	read: (request: z.infer<typeof readPacket>) => Promise<unknown>,
	write: (request: Write) => Promise<unknown>,
	guard: () => void,
) {
	let offset = 0;
	const id = randomUUID();
	do {
		guard();
		const next = packet.parse(await read({ file, offset }));
		if (next.offset !== offset) throw mismatch();
		guard();
		const ack = z
			.object({ offset: packet.shape.offset })
			.parse(await write({ ...next, id, file, expected }));
		if (ack.offset !== Math.min(offset + packetBytes, file.bytes))
			throw mismatch();
		offset = ack.offset;
	} while (offset < file.bytes);
}
