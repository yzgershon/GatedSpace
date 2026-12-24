import type { CodexItem, CodexSessionState } from "shared/codex-session/types";

const inlineChars = 16 * 1024;
const label = (value: string) =>
	value.length > 512 ? `${value.slice(0, 512)}…` : value;

/** Project the display copy only. The desktop owns the original objects, used
 * for later reads, reviews, provider recovery and local transcript rendering. */
export function linkedCodexHistory(
	state: CodexSessionState,
): CodexSessionState {
	const { threadId } = state;
	if (!threadId) return state;
	const items = state.items.map((item) => {
		const imageCount = item.images?.length ?? 0;
		const largeImages =
			(item.images?.reduce((n, image) => n + image.length, 0) ?? 0) >=
			inlineChars;
		if (item.kind !== "activity") {
			if (!largeImages) return item;
			return {
				...item,
				images: undefined,
				linkedDetails: { threadId, imageCount },
			};
		}
		// Keep live output live. Completed activities are collapsed by default.
		if (item.status === "inProgress" || item.activityType === "reasoning")
			return item;
		if (
			!largeImages &&
			item.text.length +
				(item.input?.length ?? 0) +
				(item.command?.length ?? 0) +
				item.title.length <
				inlineChars
		)
			return item;
		return {
			...item,
			title: label(item.title),
			command: item.command && label(item.command),
			text: "",
			input: undefined,
			images: undefined,
			linkedDetails: { threadId, imageCount },
		};
	});
	return { ...state, items };
}

/** Only return content already in this exact pane, conversation and turn.
 * No path, URL or arbitrary conversation lookup comes from the laptop. */
export function linkedCodexItem(
	state: CodexSessionState | undefined,
	input: {
		key: string;
		threadId: string;
		turnId: string;
		itemId: string;
		imageIndex?: number;
	},
): CodexItem {
	if (!state || state.key !== input.key || state.threadId !== input.threadId)
		throw new Error("This conversation changed. Reopen it to load details.");
	const item = state.items.find(
		(entry) => entry.id === input.itemId && entry.turnId === input.turnId,
	);
	if (item?.kind === "activity" && input.imageIndex === undefined) return item;
	if (item && item.kind !== "activity" && input.imageIndex !== undefined) {
		const image = item.images?.[input.imageIndex];
		if (image)
			return {
				id: item.id,
				turnId: item.turnId,
				kind: item.kind,
				title: item.title,
				text: "",
				images: [image],
			};
	}
	throw new Error("This item is no longer available in the desktop session.");
}
