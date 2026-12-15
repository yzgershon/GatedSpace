/** A window as persisted in `cache/rate-limits.json`. */
export interface StoredUsageWindow {
	used_percentage?: number | null;
	/** Unix SECONDS. */
	resets_at?: number | null;
	resets_label?: string | null;
}

export interface EffectiveUsageWindow {
	usedPercent: number | null;
	/** Unix seconds. Null once rolled over. */
	resetsAt: number | null;
	resetsLabel: string | null;
	/** True when the stored window had already elapsed. */
	rolledOver: boolean;
}

function isRecord(value: unknown): value is StoredUsageWindow {
	return typeof value === "object" && value !== null;
}

/**
 * Resolve a stored window against the current time.
 *
 * Returns null when there is nothing usable to show, which callers already treat
 * as "no data for this account yet".
 */
export function resolveUsageWindow(
	stored: unknown,
	nowMs: number,
): EffectiveUsageWindow | null {
	if (!isRecord(stored)) return null;

	const usedPercent =
		typeof stored.used_percentage === "number" &&
		stored.used_percentage >= 0 &&
		stored.used_percentage <= 100
			? stored.used_percentage > 0 && stored.used_percentage < 1
				? stored.used_percentage
				: Math.round(stored.used_percentage)
			: null;
	const resetsAt =
		typeof stored.resets_at === "number" ? stored.resets_at : null;
	const resetsLabel =
		typeof stored.resets_label === "string" && stored.resets_label.trim()
			? stored.resets_label
			: null;

	if (usedPercent === null && resetsAt === null && resetsLabel === null) {
		return null;
	}

	// `<=`, not `<`: at the reset moment itself the window has already rolled.
	// That instant is exactly when the old display read "100% used · resets now".
	const hasElapsed = resetsAt !== null && resetsAt * 1000 <= nowMs;
	// Expiry ends the previous reading. Only a fresh measurement can establish 0%.
	if (hasElapsed) {
		return {
			usedPercent: null,
			resetsAt: null,
			resetsLabel: null,
			rolledOver: true,
		};
	}

	return { usedPercent, resetsAt, resetsLabel, rolledOver: false };
}

/** Keep the percentage, reset time and caption tied to the same account window. */
export function claudeSidebarWindow(
	limits?: {
		fiveHourPercent?: number | null;
		fiveHourResets?: string | null;
		weeklyPercent?: number | null;
		weeklyResets?: string | null;
	} | null,
) {
	if (limits?.fiveHourPercent != null)
		return {
			label: "5h",
			description: "5-hour window",
			usedPercent: limits.fiveHourPercent,
			resets: limits.fiveHourResets,
		};
	if (limits?.weeklyPercent != null)
		return {
			label: "week",
			description: "weekly window",
			usedPercent: limits.weeklyPercent,
			resets: limits.weeklyResets,
		};
	return null;
}
