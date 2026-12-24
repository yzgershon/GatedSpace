import { randomUUID } from "node:crypto";
import { type BigIntStats, type FSWatcher, watch } from "node:fs";
import { lstat, mkdir, open, readdir, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, parse, relative, resolve, sep } from "node:path";
import { workspaceIdSchema } from "shared/linked-devices";
import { z } from "zod";
import {
	allowedFile,
	directoryRules,
	FileDigest,
	type IgnoreRules,
	ignored,
	maxEntries,
	maxFileBytes,
	missing,
	packetBytes,
} from "./file-policy";
import {
	addEntry,
	emptyInventory,
	type FileInfo,
	type Inventory,
	lower,
	scopeOf,
} from "./plan";

export const bindingSchema = z.object({
	id: workspaceIdSchema,
	cwd: z.string().min(1).max(4096),
	identity: z.string().min(1).max(120),
});
export type Binding = z.infer<typeof bindingSchema>;

function samePath(a: string, b: string) {
	return relative(a, b) === "";
}
const info = (path: string) => lstat(path, { bigint: true });
export async function bindRoot(id: string, cwd: string): Promise<Binding> {
	if (
		!isAbsolute(cwd) ||
		cwd.startsWith("\\\\") ||
		samePath(cwd, parse(cwd).root) ||
		samePath(cwd, homedir())
	)
		throw new Error("Choose a workspace folder on a local drive.");
	const root = resolve(cwd);
	const meta = await info(root);
	if (
		!meta.isDirectory() ||
		meta.isSymbolicLink() ||
		!samePath(root, await realpath(root))
	)
		throw new Error("Choose a real folder, outside linked directories.");
	return bindingSchema.parse({
		id,
		cwd: root,
		identity: [meta.dev, meta.ino, meta.birthtimeNs].join(":"),
	});
}
export async function confirmRoot(root: Binding) {
	if ((await bindRoot(root.id, root.cwd)).identity !== root.identity)
		throw new Error("The workspace folder was replaced. Compare it again.");
}
export async function maybeStat(path: string) {
	try {
		return await info(path);
	} catch (error) {
		if (missing(error)) return null;
		throw error;
	}
}
function plainFile(stat: BigIntStats) {
	return (
		stat.isFile() &&
		!stat.isSymbolicLink() &&
		stat.nlink === 1n &&
		stat.size <= BigInt(maxFileBytes)
	);
}
function stamp(stat: BigIntStats) {
	return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(":");
}

/** Reopen an ordinary file with a stable identity, even if an editor swaps
 * a file during the scan. The cache never authorizes a read or write. */
export async function fingerprint(
	absolute: string,
	path: string,
	meta?: BigIntStats,
) {
	const before = meta ?? (await info(absolute));
	if (!plainFile(before)) return null;
	const file = await open(absolute, "r");
	try {
		const check = async () => {
			if (stamp(await file.stat({ bigint: true })) !== stamp(before))
				throw new Error("File changed during comparison.");
		};
		await check();
		const digest = new FileDigest();
		let offset = 0;
		const bytes = Number(before.size);
		const data = Buffer.allocUnsafe(Math.min(bytes, packetBytes));
		while (offset < bytes) {
			const { bytesRead } = await file.read(
				data,
				0,
				Math.min(data.length, bytes - offset),
				offset,
			);
			if (!bytesRead) throw new Error("File shortened during comparison.");
			digest.update(data.subarray(0, bytesRead));
			offset += bytesRead;
		}
		await check();
		const hashes = digest.finish();
		return hashes ? { path, bytes, ...hashes } : null;
	} finally {
		await file.close();
	}
}

async function overlapRoots(root: Binding) {
	const imported = join(root.cwd, "From-Laptop");
	const entry = await maybeStat(imported);
	if (!entry) return new Set<string>();
	if (!entry.isDirectory() || entry.isSymbolicLink())
		throw new Error("Review the From-Laptop folder before syncing.");
	const names = await readdir(imported);
	return new Set(names.filter(allowedFile).map(lower));
}
async function checkDirectory(path: string) {
	const meta = await info(path);
	if (
		!meta.isDirectory() ||
		meta.isSymbolicLink() ||
		!samePath(path, await realpath(path))
	)
		throw new Error("Sync cannot traverse a link or junction.");
	const git = await maybeStat(join(path, ".git"));
	if (git && (!git.isDirectory() || git.isSymbolicLink()))
		throw new Error("Linked Git worktrees are kept separate.");
}

export async function approvedPath(
	root: Binding,
	path: string,
	createParents = false,
) {
	if (!allowedFile(path)) throw new Error("This path is excluded from sync.");
	await confirmRoot(root);
	if ((await overlapRoots(root)).has(scopeOf(path)))
		throw new Error(
			"A separate import exists in From-Laptop. Review both copies first.",
		);
	let prefix = "";
	let rules: IgnoreRules = [];
	const parts = path.split("/");
	for (let i = 0; i < parts.length; i++) {
		const parent = join(root.cwd, prefix);
		rules = await directoryRules(root.cwd, prefix, rules);
		const name = prefix + parts[i];
		const absolute = join(root.cwd, name);
		const dir = i < parts.length - 1;
		if (ignored(rules, name, dir))
			throw new Error("This path is ignored on this computer.");
		const meta = await maybeStat(absolute);
		if (!dir) {
			if (
				meta &&
				(!plainFile(meta) || !samePath(absolute, await realpath(absolute)))
			)
				throw new Error("This file cannot be synced safely.");
			return { absolute, meta };
		}
		if (!meta && createParents) {
			try {
				await mkdir(absolute);
			} catch (error) {
				// A second transfer may just have created this ancestor. Still
				// verify the winner below before descending into the directory.
				if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
			}
		}
		await checkDirectory(absolute);
		prefix = `${name}/`;
		if (!samePath(parent, resolve(absolute, "..")))
			throw new Error("Unexpected folder.");
	}
	throw new Error("Invalid sync path.");
}

export class WorkspaceTree {
	private rules = new Map<string, IgnoreRules>();
	policyId = randomUUID();
	// Evaluate the receiving computer's ignore files even for paths that
	// don't exist yet. Never send the contents of an ignore file to a peer.
	excludesIncoming(path: string) {
		for (
			let i = path.lastIndexOf("/");
			i > 0;
			i = path.lastIndexOf("/", i - 1)
		) {
			const rules = this.rules.get(lower(path.slice(0, i + 1)));
			if (rules) return ignored(rules, path, false);
		}
		return ignored(this.rules.get("") ?? [], path, false);
	}
	private cache = new Map<string, { stamp: string; file: FileInfo | null }>();
	private snapshot?: Inventory;
	private watcher?: FSWatcher;
	private dirty = new Set<string>();
	private full = true;
	private lastFull = 0;
	private closed = false;
	constructor(
		readonly root: Binding,
		private changed: () => void,
	) {}
	private startWatch() {
		if (this.watcher || this.closed) return;
		try {
			this.watcher = watch(
				this.root.cwd,
				{ recursive: true, persistent: false },
				(_event, file) => {
					if (this.closed) return;
					const path = file?.split(sep).join("/");
					if (
						!path ||
						/(^|\/)(?:\.gitignore|\.gatedspaceignore|\.git)$|^From-Laptop(?:\/|$)/i.test(
							path,
						) ||
						this.dirty.size > 1024
					)
						this.full = true;
					else if (allowedFile(path)) this.dirty.add(path);
					else return;
					this.changed();
				},
			);
			this.watcher.on("error", () => {
				this.watcher?.close();
				this.watcher = undefined;
				this.full = true;
				this.changed();
			});
		} catch {
			this.watcher = undefined;
		}
	}
	close() {
		this.closed = true;
		this.watcher?.close();
		this.watcher = undefined;
		this.cache.clear();
		this.snapshot = undefined;
	}
	invalidate(path: string) {
		this.dirty.add(path);
		this.cache.delete(path);
	}
	canRead(file: FileInfo, stat: BigIntStats) {
		const cached = this.cache.get(file.path);
		return cached?.file?.hash === file.hash && cached.stamp === stamp(stat);
	}
	private async entry(scan: Inventory, path: string, meta: BigIntStats) {
		if (!plainFile(meta)) {
			scan.blocked.add(lower(path));
			return;
		}
		const key = stamp(meta);
		let cached = this.cache.get(path);
		if (!cached || cached.stamp !== key) {
			cached = {
				stamp: key,
				file: await fingerprint(join(this.root.cwd, path), path, meta),
			};
			this.cache.set(path, cached);
		}
		if (cached.file) addEntry(scan, cached.file);
		else scan.blocked.add(lower(path));
	}
	private async update(files: Set<string>, guard: () => void) {
		const prev = this.snapshot;
		if (!prev || prev.errors) return null;
		if (!files.size) return prev;
		const next = {
			...prev,
			files: new Map(prev.files),
			blocked: new Set(prev.blocked),
		};
		for (const path of files) {
			guard();
			const id = lower(path);
			if (next.blocked.has(id) || next.files.get(id)?.path !== path)
				return null;
			try {
				const { meta } = await approvedPath(this.root, path);
				if (!meta) return null;
				next.files.delete(id);
				await this.entry(next, path, meta);
			} catch {
				return null;
			}
		}
		return next;
	}
	async scan(guard: () => void, force = false): Promise<Inventory> {
		guard();
		await confirmRoot(this.root);
		this.startWatch();
		const pending = this.dirty;
		this.dirty = new Set();
		const full =
			force ||
			!this.watcher ||
			this.full ||
			Date.now() - this.lastFull > 300_000;
		this.full = false;
		const check = () => {
			guard();
			if (this.closed) throw new Error("Folder sync paused.");
		};
		try {
			if (!full) {
				const next = await this.update(pending, check);
				if (next) {
					this.snapshot = next;
					return next;
				}
			}
			if (force) this.cache.clear();
			const result = emptyInventory();
			const policies = new Map<string, IgnoreRules>();
			result.overlaps = await overlapRoots(this.root);
			const queue: Array<{ prefix: string; parents: IgnoreRules }> = [
				{ prefix: "", parents: [] },
			];
			const seen = new Set<string>();
			const walk = async () => {
				while (queue.length) {
					check();
					const task = queue.pop();
					if (!task) break;
					const { prefix, parents } = task;
					const dir = join(this.root.cwd, prefix);
					let rules: IgnoreRules;
					let names: import("node:fs").Dirent[];
					try {
						if (prefix) {
							const git = await maybeStat(join(dir, ".git"));
							if (git && (!git.isDirectory() || git.isSymbolicLink())) {
								result.blocked.add(lower(prefix.slice(0, -1)));
								continue;
							}
							await checkDirectory(dir);
						}
						rules = await directoryRules(this.root.cwd, prefix, parents);
						if (rules.length > parents.length)
							policies.set(lower(prefix), rules);
						names = await readdir(dir, { withFileTypes: true });
					} catch (error) {
						if (!prefix) throw error;
						result.blocked.add(lower(prefix.slice(0, -1)));
						result.errors++;
						continue;
					}
					const todo: string[] = [];
					for (const item of names) {
						const path = prefix + item.name;
						if (!allowedFile(path)) {
							result.excluded++;
							continue;
						}
						const key = lower(path);
						if (seen.has(key))
							throw new Error(
								"Names differ only by case or Unicode spelling. Rename one before syncing.",
							);
						seen.add(key);
						if (seen.size > maxEntries)
							throw new Error(
								"Too many files. Add generated folders to .gatedspaceignore.",
							);
						if (
							item.isSymbolicLink() ||
							ignored(rules, path, item.isDirectory()) ||
							result.overlaps.has(scopeOf(path))
						) {
							result.blocked.add(key);
							continue;
						}
						if (item.isDirectory()) {
							queue.push({ prefix: `${path}/`, parents: rules });
							continue;
						}
						if (!item.isFile()) {
							result.blocked.add(key);
							continue;
						}
						todo.push(path);
					}
					const worker = async () => {
						while (todo.length) {
							check();
							const path = todo.pop();
							if (!path) break;
							try {
								const meta = await info(join(this.root.cwd, path));
								await this.entry(result, path, meta);
							} catch {
								result.blocked.add(lower(path));
								result.errors++;
							}
						}
					};
					await Promise.all(
						Array.from({ length: Math.min(todo.length, 5) }, worker),
					);
				}
			};
			await walk();
			check();
			await confirmRoot(this.root);
			for (const key of this.cache.keys())
				if (!seen.has(lower(key))) this.cache.delete(key);
			this.lastFull = Date.now();
			this.rules = policies;
			this.policyId = randomUUID();
			this.snapshot = result;
			return result;
		} catch (error) {
			this.full = true;
			throw error;
		}
	}
}
