import { digestSchema } from "@superset/shared/continuity";
import { z } from "zod";
import { allowedFile, maxEntries, maxFileBytes, sha } from "./file-policy";

export const relativeName = z
	.string()
	.refine(allowedFile, "Unavailable sync path.");
export const fileInfo = z
	.object({
		path: relativeName,
		bytes: z.number().int().min(0).max(maxFileBytes),
		hash: digestSchema,
		content: digestSchema,
	})
	.strict();
export type FileInfo = z.infer<typeof fileInfo>;
export const pageSize = 2000;
export const scanPage = z
	.object({
		id: z.uuid(),
		policy: z.uuid(),
		base: z.uuid().nullable(),
		count: z.number().int().min(0).max(maxEntries),
		offset: z.number().int().min(0).max(maxEntries),
		entries: z.array(fileInfo).max(pageSize),
		// A skipped file is not a deletion. Never "restore" a path over a
		// local exclusion, credential, unreadable directory, or imported copy.
		blocked: z.array(relativeName).max(pageSize),
		removed: z.array(relativeName).max(pageSize),
		overlaps: z.array(relativeName).max(4096),
		excluded: z.number().int().nonnegative(),
		errors: z.number().int().nonnegative(),
	})
	.strict();
export type ScanPage = z.infer<typeof scanPage>;
export const lower = (path: string) => path.normalize("NFC").toLowerCase();
export function scopeOf(path: string) {
	return lower(path.split("/")[0] ?? "");
}

export interface Inventory {
	files: Map<string, FileInfo>;
	blocked: Set<string>;
	overlaps: Set<string>;
	excluded: number;
	errors: number;
}
export function emptyInventory(): Inventory {
	return {
		files: new Map(),
		blocked: new Set(),
		overlaps: new Set(),
		excluded: 0,
		errors: 0,
	};
}
export function addEntry(scan: Inventory, file: FileInfo) {
	const id = lower(file.path);
	if (scan.files.has(id))
		throw new Error(
			"Two files have the same Windows name. Rename one and compare again.",
		);
	scan.files.set(id, file);
}
function excludes(scan: Inventory, id: string) {
	for (
		let path = id;
		path;
		path = path.slice(0, Math.max(0, path.lastIndexOf("/")))
	) {
		if (scan.blocked.has(path) || (path !== id && scan.files.has(path)))
			return true;
	}
	return false;
}
export type Direction = "laptop" | "desktop";
export type FileDecision =
	| Direction
	| "equal"
	| "lineEndings"
	| "conflict"
	| "missing"
	| "excluded";
export interface Difference {
	path: string;
	laptop?: FileInfo;
	desktop?: FileInfo;
	action: FileDecision;
}
export type Baseline = Map<string, string>;
/** Direction names refer to the source. A missing file with a known base
 * may have been deliberately removed. Never propagate a deletion or recreate
 * it automatically. A CRLF-only edit leaves the other computer's style alone. */
function decide(
	a: FileInfo | undefined,
	b: FileInfo | undefined,
	base?: string,
): FileDecision {
	if (!a || !b) return base ? "missing" : a ? "laptop" : "desktop";
	if (a.path !== b.path) return "conflict";
	if (a.hash === b.hash) return "equal";
	if (a.content === b.content) return "lineEndings";
	if (base === a.content) return "desktop";
	if (base === b.content) return "laptop";
	return "conflict";
}
export function planFiles(
	laptop: Inventory,
	desktop: Inventory,
	base: Baseline,
) {
	const items: Difference[] = [];
	const blockedScopes = new Set([...laptop.overlaps, ...desktop.overlaps]);
	// A directory on one side can be a file on the other.
	const dirs = new Set<string>();
	for (const tree of [laptop, desktop]) {
		for (const path of [...tree.files.keys(), ...tree.blocked]) {
			let i = path.lastIndexOf("/");
			while (i > 0) {
				const parent = path.slice(0, i);
				if (dirs.has(parent)) break;
				dirs.add(parent);
				i = path.lastIndexOf("/", i - 1);
			}
		}
	}
	for (const id of new Set([...laptop.files.keys(), ...desktop.files.keys()])) {
		const a = laptop.files.get(id);
		const b = desktop.files.get(id);
		const path = a?.path ?? b?.path;
		if (!path) continue;
		const action =
			blockedScopes.has(scopeOf(path)) ||
			dirs.has(id) ||
			excludes(laptop, id) ||
			excludes(desktop, id)
				? "excluded"
				: decide(a, b, base.get(id));
		items.push({ path, laptop: a, desktop: b, action });
	}
	return items.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

export function reviewId(items: Difference[]) {
	return sha(
		JSON.stringify(
			items.map((x) => [x.path, x.laptop?.hash, x.desktop?.hash, x.action]),
		),
	);
}
export function checkpoint(
	items: Difference[],
	previous: Baseline,
	selected: Set<string>,
) {
	const next = new Map<string, string>();
	for (const item of items) {
		const key = lower(item.path);
		const before = previous.get(key);
		const agreed =
			selected.has(scopeOf(key)) &&
			(item.action === "equal" || item.action === "lineEndings");
		const hash = agreed ? item.laptop?.content : before;
		if (hash) next.set(key, hash);
	}
	// Preserve tombstones for excluded, temporarily offline and removed files.
	for (const [key, hash] of previous) if (!next.has(key)) next.set(key, hash);
	return next;
}
