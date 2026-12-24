import { type CodexModel, list, record, text } from "./types";

export function defaultCodexEffort(model?: CodexModel) {
	if (!model || model.efforts.includes("xhigh")) return "xhigh";
	return model.efforts.includes(model.defaultEffort)
		? model.defaultEffort
		: model.efforts.at(-1) || "medium";
}

/** Retain a user's choice across models, reconnects and catalog refreshes. */
export function resolveCodexEffort(
	model: CodexModel | undefined,
	preferred?: string,
) {
	if (preferred && (!model || model.efforts.includes(preferred)))
		return preferred;
	return defaultCodexEffort(model);
}

export function isCodexModelError(error?: string | null) {
	return (
		!!error &&
		/model_not_found|model[^\n]*(?:not supported|unavailable|does not exist)/i.test(
			error,
		)
	);
}

export type CodexCredits =
	| { kind: "unlimited" }
	| { kind: "balance"; balance: number };

/** Purchased credits belong to the account, independently of each model's windows. */
function parseCredits(input: unknown): CodexCredits | null {
	const { balance, unlimited } = record(input);
	if (unlimited === true) return { kind: "unlimited" };
	const amount =
		typeof balance === "string" && /^\d+(?:\.\d+)?$/.test(balance.trim())
			? Number(balance)
			: balance;
	return typeof amount === "number" && Number.isFinite(amount) && amount >= 0
		? { kind: "balance", balance: amount }
		: null;
}

export function formatCodexCredits(credits?: CodexCredits | null) {
	if (!credits) return null;
	if (credits.kind === "unlimited") return "Unlimited";
	const formatter = new Intl.NumberFormat(undefined, {
		maximumFractionDigits: 2,
	});
	return credits.balance > 0 && credits.balance < 0.01
		? `<${formatter.format(0.01)}`
		: formatter.format(credits.balance);
}

export function normalizeCodexLimits(value: unknown, model?: string) {
	const result = record(value);
	const buckets = record(result.rateLimitsByLimitId);
	const match = model
		? Object.values(buckets).find(
				(bucket) => record(bucket).normalModelSlug === model,
			)
		: undefined;
	const limit = record(match ?? buckets.codex ?? result.rateLimits);
	const credits =
		parseCredits(record(buckets.codex).credits) ??
		parseCredits(record(result.rateLimits).credits) ??
		parseCredits(limit.credits);
	const windows = [record(limit.primary), record(limit.secondary)];
	const five = windows.find((w) => w.windowDurationMins === 300);
	const weekly = windows.find((w) => w.windowDurationMins === 10080);
	const percent = (w?: Record<string, unknown>) =>
		typeof w?.usedPercent === "number" && Number.isFinite(w.usedPercent)
			? Math.min(100, Math.max(0, w.usedPercent))
			: null;
	const resetLabel = (w?: Record<string, unknown>) => {
		const resetsAt = w?.resetsAt;
		if (typeof resetsAt !== "number" || !Number.isFinite(resetsAt)) return null;
		const date = new Date(resetsAt * 1000);
		return Number.isNaN(date.getTime())
			? null
			: date.toLocaleString(undefined, {
					month: "short",
					day: "numeric",
					hour: "numeric",
					minute: "2-digit",
				});
	};
	// Some plans expose only a weekly window. Prefer five hours when reported,
	// then a week, then another explicit window; never invent a five-hour limit.
	const selected = [five, weekly, ...windows].find(
		(w) =>
			percent(w) !== null &&
			typeof w?.windowDurationMins === "number" &&
			Number.isFinite(w.windowDurationMins) &&
			w.windowDurationMins > 0,
	);
	const minutes = Number(selected?.windowDurationMins);
	const hours = minutes / 60;
	const window = selected
		? {
				usedPercent: percent(selected) as number,
				label:
					minutes === 10080
						? "week"
						: minutes % 60 === 0
							? `${hours}h`
							: `${minutes}m`,
				description:
					minutes === 10080
						? "weekly window"
						: minutes % 60 === 0
							? `${hours}-hour window`
							: `${minutes}-minute window`,
				resets: resetLabel(selected),
			}
		: null;
	return {
		label: "Codex",
		...(credits ? { credits } : {}),
		window,
		fiveHourPercent: percent(five),
		weeklyPercent: percent(weekly),
		fiveHourResets: resetLabel(five),
		weeklyResets: resetLabel(weekly),
	};
}

export type CodexLimits = ReturnType<typeof normalizeCodexLimits>;

export function normalizeCodexSkills(value: unknown) {
	return list(record(value).data)
		.flatMap((row) => list(record(row).skills))
		.map(record)
		.filter((s) => s.enabled === true && text(s.name) && text(s.path))
		.map((s) => ({
			name: text(s.name),
			path: text(s.path),
			description:
				text(record(s.interface).shortDescription) ||
				text(s.shortDescription) ||
				text(s.description),
		}));
}

export function mentionedSkills(
	message: string,
	skills: ReturnType<typeof normalizeCodexSkills>,
) {
	const names = new Set(
		[...message.matchAll(/(?:^|\s)\$([\w.:-]+)(?=$|\s|[,;!?])/g)].map(
			(m) => m[1],
		),
	);
	return skills
		.filter((skill) => names.has(skill.name))
		.map(({ name, path }) => ({ type: "skill" as const, name, path }));
}
