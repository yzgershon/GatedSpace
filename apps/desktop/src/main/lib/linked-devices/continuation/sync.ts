import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { digestSchema } from "@superset/shared/continuity";
import type { FolderStatus } from "shared/linked-continuation";
import { z } from "zod";
import { Comparison } from "./comparison";
import { allowedFile, sha } from "./file-policy";
import { copyFileParts, packet } from "./file-transfer";
import { type Binding, bindingSchema } from "./files";
import {
	type Baseline,
	checkpoint,
	type Difference,
	type Direction,
	planFiles,
	scopeOf,
} from "./plan";
import {
	compareReplica,
	type FolderCall,
	FolderReplica,
	filterIncoming,
} from "./replica";

export const syncConfig = z.object({
	peer: z.uuid(),
	grant: z.uuid(),
	desktopId: z.string().min(1).max(90),
	local: bindingSchema,
	selection: z
		.array(
			z
				.string()
				.max(256)
				.refine((x) => !x.includes("/") && allowedFile(x)),
		)
		.max(4096),
	enabled: z.boolean(),
	baseline: z.uuid(),
});
export type SyncConfig = z.infer<typeof syncConfig>;

const stored = z.object({
	pair: digestSchema,
	files: z.array(z.tuple([z.string().max(1024), digestSchema])).max(500_000),
});
type Snapshot = Awaited<ReturnType<typeof compareReplica>>;
interface Hooks {
	desktop: FolderCall;
	changed: () => void;
	guard: () => void;
	update: (next: FolderStatus) => void;
	configure: (config: SyncConfig) => void;
}

function different() {
	return new Error(
		"Files changed after your review. Check the updated comparison before continuing.",
	);
}
function sourceOf(item: Difference) {
	if (item.action === "desktop" || item.action === "laptop") return item.action;
	throw different();
}

/** The laptop is the only planner. Both machines enforce policy on disk.
 * A fresh comparison after disconnect recovers acknowledged writes by content,
 * without retrying a stale mutation or relying on either machine's clock. */
export class FolderSync {
	private replica: FolderReplica;
	private left?: Snapshot;
	private right?: Snapshot;
	private base?: Baseline;
	private closed = false;
	private busy = false;
	private digest?: string;
	private pair: string;
	comparison?: Comparison;
	constructor(
		private config: SyncConfig,
		private storage: string,
		private hooks: Hooks,
	) {
		this.pair = sha(
			JSON.stringify([
				config.peer,
				config.grant,
				config.desktopId,
				config.local.id,
				config.local.cwd,
				config.local.identity,
			]),
		);
		this.replica = new FolderReplica(
			config.local,
			join(storage, "incoming"),
			hooks.changed,
		);
	}
	get active() {
		return this.busy;
	}
	get settings() {
		return this.config;
	}
	close() {
		this.closed = true;
		void this.replica.close();
	}
	private guard = () => {
		if (this.closed) throw new Error("Folder sync paused.");
		this.hooks.guard();
	};
	private emit(
		state: FolderStatus["state"],
		message?: string,
		done = 0,
		total = 0,
	) {
		if (this.closed) return;
		this.hooks.update({
			state,
			localId: this.config.local.id,
			desktopId: this.config.desktopId,
			enabled: this.config.enabled,
			done,
			total,
			message,
			report: this.comparison?.report,
		});
	}
	private get baselinePath() {
		return join(this.storage, `${this.config.baseline}.json`);
	}
	private async load() {
		if (this.base) return this.base;
		if (!this.config.selection.length) return new Map<string, string>();
		try {
			const content = await readFile(this.baselinePath, "utf8");
			const data = stored.parse(JSON.parse(content));
			if (data.pair !== this.pair) throw different();
			this.digest = sha(content);
			this.base = new Map(data.files);
			return this.base;
		} catch {
			throw new Error(
				"Sync history is unavailable. Compare the folders and review changes again.",
			);
		}
	}
	private async save(next: Baseline) {
		this.guard();
		const content = JSON.stringify({ pair: this.pair, files: [...next] });
		const digest = sha(content);
		if (digest === this.digest) return;
		await mkdir(this.storage, { recursive: true, mode: 0o700 });
		const temporary = join(this.storage, `${randomUUID()}.tmp`);
		try {
			await writeFile(temporary, content, { mode: 0o600, flag: "wx" });
			this.guard();
			await rename(temporary, this.baselinePath);
			this.base = next;
			this.digest = digest;
		} finally {
			await unlink(temporary).catch(() => {});
		}
	}
	private local: FolderCall = (op) => this.replica.call(op, this.guard);
	async preview(review: string, path: string) {
		this.guard();
		const row = this.comparison?.items.find((d) => d.path === path);
		if (
			this.busy ||
			this.comparison?.report.id !== review ||
			row?.action !== "conflict" ||
			!this.left ||
			!this.right
		)
			throw different();
		const read = async (from: Direction, index: Snapshot, call: FolderCall) => {
			const file = row[from];
			if (!file || file.bytes > 256 * 1024)
				throw new Error("Preview is available for text files up to 256 KiB.");
			const result = packet.parse(
				await call({
					type: "read",
					id: index.id,
					request: { file, offset: 0 },
				}),
			);
			this.guard();
			const bytes = Buffer.from(result.data, "base64");
			if (
				result.offset !== 0 ||
				bytes.length !== file.bytes ||
				sha(bytes) !== file.hash
			)
				throw different();
			if (!bytes.includes(0)) {
				try {
					return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
				} catch {
					/* Binary data stays out of the preview. */
				}
			}
			throw new Error(
				"Open this file in its original app to compare versions.",
			);
		};
		const [laptop, desktop] = await Promise.all([
			read("laptop", this.left, this.local),
			read("desktop", this.right, this.hooks.desktop),
		]);
		if (this.comparison?.report.id !== review) throw different();
		return { laptop, desktop };
	}
	private async compare(
		selection: Set<string> | null,
		force: boolean,
		issues?: Map<string, string>,
	) {
		const prior = await this.load();
		const [left, right] = await Promise.all([
			compareReplica(this.local, this.guard, this.left, force),
			compareReplica(this.hooks.desktop, this.guard, this.right, force),
		]);
		this.guard();
		this.left = left;
		this.right = right;
		const items = planFiles(left.tree, right.tree, prior);
		await Promise.all([
			filterIncoming(items, "laptop", left, this.local, this.guard),
			filterIncoming(items, "desktop", right, this.hooks.desktop, this.guard),
		]);
		this.guard();
		this.comparison = new Comparison(
			items,
			left.tree,
			right.tree,
			selection,
			issues,
		);
		return this.comparison;
	}
	private async transfer(item: Difference, from: Direction) {
		const file = item[from];
		if (!file || !this.left || !this.right) throw different();
		const [src, dst] =
			from === "laptop"
				? [this.local, this.hooks.desktop]
				: [this.hooks.desktop, this.local];
		const [a, b] =
			from === "laptop" ? [this.left, this.right] : [this.right, this.left];
		const existing = item[from === "laptop" ? "desktop" : "laptop"];
		if (existing && existing.path !== file.path)
			throw new Error("Resolve the different filename spelling on disk first.");
		await copyFileParts(
			file,
			existing?.hash ?? null,
			(request) => src({ type: "read", id: a.id, request }),
			(request) => dst({ type: "write", id: b.id, request }),
			this.guard,
		);
	}
	async run(
		command:
			| { action: "compare" | "refresh" | "scheduled" }
			| { action: "enable"; review: string; selection: string[] }
			| { action: "resolve"; review: string; path: string; source: Direction },
	) {
		this.guard();
		if (this.busy) throw new Error("Wait for the current comparison.");
		this.busy = true;
		try {
			this.emit("comparing");
			let selected = new Set(this.config.selection);
			const current = await this.compare(
				selected.size ? selected : null,
				command.action === "refresh",
			);
			if (
				command.action === "compare" ||
				(!this.config.enabled && command.action === "refresh")
			) {
				this.emit("review");
				return;
			}
			if (command.action === "enable" || command.action === "resolve") {
				if (command.review !== current.report.id) {
					this.emit("review", different().message);
					return;
				}
			}
			if (command.action === "enable") {
				selected = new Set(command.selection);
				if (current.report.errors)
					throw new Error(
						"Some files could not be compared. Check them before starting sync.",
					);
				const eligible = new Set(
					current.report.scopes
						.filter(
							(x) =>
								!x.overlap &&
								x.equal +
									x.lineEndings +
									x.conflict +
									x.missing +
									x.laptop +
									x.desktop >
									0,
						)
						.map((x) => x.key),
				);
				if (!selected.size || [...selected].some((key) => !eligible.has(key)))
					throw different();
				await this.save(checkpoint(current.items, await this.load(), selected));
				this.guard();
				this.config = syncConfig.parse({
					...this.config,
					selection: [...selected],
					enabled: true,
				});
				this.hooks.configure(this.config);
			}
			const issues = new Map<string, string>();
			let items = current.items.filter(
				(item) =>
					selected.has(scopeOf(item.path)) &&
					(item.action === "laptop" || item.action === "desktop"),
			);
			if (command.action === "resolve") {
				const requested = current.items.find(
					(item) => item.path === command.path,
				);
				if (
					!this.config.enabled ||
					!requested ||
					!selected.has(scopeOf(command.path)) ||
					(requested.action !== "conflict" && requested.action !== "missing") ||
					!requested[command.source]
				)
					throw different();
				items = [requested];
			}
			if (!this.config.enabled)
				throw new Error("Review and enable folder sync first.");
			await this.save(checkpoint(current.items, await this.load(), selected));
			const total = items.length;
			if (total) {
				let done = 0;
				let lastUpdate = 0;
				this.emit("syncing", undefined, 0, total);
				const worker = async () => {
					while (items.length) {
						this.guard();
						if (issues.size >= 20)
							throw new Error(
								"Several files could not be copied. Check both folders and compare again.",
							);
						const item = items.pop();
						if (!item) break;
						try {
							await this.transfer(
								item,
								command.action === "resolve" ? command.source : sourceOf(item),
							);
						} catch {
							this.guard();
							issues.set(
								item.path,
								"Check for new edits, excluded paths or insufficient space. Compare again.",
							);
							if (issues.size >= 20)
								throw new Error(
									"Several files could not be copied. Check both folders and compare again.",
								);
						}
						done++;
						if (Date.now() - lastUpdate > 250 || done === total) {
							lastUpdate = Date.now();
							this.emit("syncing", undefined, done, total);
						}
					}
				};
				const jobs = await Promise.allSettled(
					Array.from({ length: Math.min(total, 3) }, worker),
				);
				for (const job of jobs) if (job.status === "rejected") throw job.reason;
				const after = await this.compare(selected, false, issues);
				await this.save(checkpoint(after.items, await this.load(), selected));
			} else if (command.action === "enable" && this.left && this.right) {
				this.comparison = new Comparison(
					current.items,
					this.left.tree,
					this.right.tree,
					selected,
				);
			}
			this.guard();
			this.emit(
				issues.size ? "error" : "ready",
				issues.size
					? "Some files could not be synced. Review them before trying again."
					: undefined,
				total,
				total,
			);
		} catch (error) {
			this.emit(
				"error",
				error instanceof Error
					? error.message.slice(0, 240)
					: "Check the linked folders.",
			);
			throw error;
		} finally {
			this.busy = false;
		}
	}
}

export function newConfig(
	local: Binding,
	peer: string,
	grant: string,
	desktopId: string,
) {
	return syncConfig.parse({
		local,
		peer,
		grant,
		desktopId,
		selection: [],
		enabled: false,
		baseline: randomUUID(),
	});
}
