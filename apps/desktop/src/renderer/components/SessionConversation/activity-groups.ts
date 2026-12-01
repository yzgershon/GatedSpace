type TranscriptEntry<T> =
	| { kind: "item"; item: T }
	| { kind: "activity"; key: string; items: T[]; types: Set<string> };

/** Keep each run keyed to its preceding message while streaming items are finalized. */
export function groupTranscriptActivity<T extends { id: string }>(
	items: readonly T[],
	activityType: (item: T) => string | undefined,
): TranscriptEntry<T>[] {
	const entries: TranscriptEntry<T>[] = [];
	for (const item of items) {
		const type = activityType(item);
		const previous = entries.at(-1);
		if (type === undefined) {
			entries.push({ kind: "item", item });
		} else if (previous?.kind === "activity") {
			previous.items.push(item);
			previous.types.add(type);
		} else {
			entries.push({
				kind: "activity",
				key: `activity-after:${previous?.item.id ?? ""}`,
				items: [item],
				types: new Set([type]),
			});
		}
	}
	return entries;
}

function categoryLabel(type: string): string {
	switch (type) {
		case "fileChange":
			return "Edited files";
		case "commandExecution":
			return "Ran commands";
		case "read":
			return "Read files";
		case "search":
			return "Searched files";
		case "webSearch":
			return "Searched the web";
		case "webFetch":
			return "Fetched web pages";
		case "browser":
			return "Used browser";
		case "imageView":
			return "Viewed images";
		case "reasoning":
			return "Reasoning summary";
		default:
			return "Used tools";
	}
}

export function activityGroupLabel(types: ReadonlySet<string>): string {
	const labels = new Set(Array.from(types, categoryLabel));
	return Array.from(labels, (label, index) =>
		index ? label[0].toLowerCase() + label.slice(1) : label,
	).join(", ");
}
