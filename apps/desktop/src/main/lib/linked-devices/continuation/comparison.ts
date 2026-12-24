import type {
	CompareCounts,
	ComparePath,
	CompareReport,
	CompareScope,
	inspectRequest,
} from "shared/linked-continuation";
import type { z } from "zod";
import { type Difference, type Inventory, reviewId, scopeOf } from "./plan";

const counts = (): CompareCounts => ({
	equal: 0,
	lineEndings: 0,
	laptop: 0,
	desktop: 0,
	conflict: 0,
	missing: 0,
	excluded: 0,
	bytes: 0,
});
export class Comparison {
	readonly report: CompareReport;
	constructor(
		readonly items: Difference[],
		a: Inventory,
		b: Inventory,
		selection: Set<string> | null,
		readonly issues = new Map<string, string>(),
	) {
		const scopes = new Map<string, CompareScope>();
		const overlap = new Set([...a.overlaps, ...b.overlaps]);
		const get = (path: string) => {
			const key = scopeOf(path);
			let scope = scopes.get(key);
			if (!scope) {
				scope = {
					key,
					name: path.split("/")[0] ?? key,
					...counts(),
					overlap: overlap.has(key),
					selected: false,
				};
				scopes.set(key, scope);
			}
			return scope;
		};
		const totals = counts();
		for (const item of items) {
			const row = get(item.path);
			for (const counter of [row, totals]) {
				counter[item.action]++;
				if (item.action === "laptop" || item.action === "desktop")
					counter.bytes += item[item.action]?.bytes ?? 0;
			}
		}
		for (const key of overlap) get(key);
		const rows = [...scopes.values()];
		for (const row of rows) {
			const eligible = !!(
				row.equal +
				row.lineEndings +
				row.laptop +
				row.desktop +
				row.conflict +
				row.missing
			);
			row.selected = eligible && !row.overlap && !!selection?.has(row.key);
		}
		this.report = {
			...totals,
			id: reviewId(items),
			scopes: rows,
			skipped: a.excluded + b.excluded + a.blocked.size + b.blocked.size,
			errors: a.errors + b.errors + issues.size,
			time: Date.now(),
		};
	}
	inspect(filter: z.infer<typeof inspectRequest>) {
		if (filter.id !== this.report.id)
			throw new Error("The comparison has changed. Refresh the list.");
		const needle = filter.query.trim().toLowerCase();
		const rows: ComparePath[] = [];
		let total = 0;
		for (const item of this.items) {
			if (filter.scope && scopeOf(item.path) !== filter.scope) continue;
			if (needle && !item.path.toLowerCase().includes(needle)) continue;
			const problem = this.issues.get(item.path);
			if (
				filter.filter === "attention" &&
				!problem &&
				item.action !== "conflict" &&
				item.action !== "missing"
			)
				continue;
			if (
				filter.filter === "changes" &&
				item.action !== "laptop" &&
				item.action !== "desktop"
			)
				continue;
			if (total++ >= filter.offset && rows.length < 60)
				rows.push({
					path: item.path,
					action: problem ? "error" : item.action,
					problem,
					laptop: item.laptop?.bytes,
					desktop: item.desktop?.bytes,
				});
		}
		return { total, rows };
	}
}
