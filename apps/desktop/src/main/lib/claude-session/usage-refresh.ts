/** Profile-scoped Claude Code usage. The CLI owns authentication and plan access. */
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { listClaudeProfiles } from "main/lib/claude-profile";
import {
	parsePlanUsage,
	parseUsageReport,
	toQuotaSnapshot,
	type UsageReport,
} from "shared/claude-session/usage-report";
import { latestQuotaReset, resetEpochMs } from "shared/usage-recovery";
import { resolveUsageWindow } from "shared/usage-window";
import { resolveNativeClaude } from "./resolve-native";

/** A one-shot local command; if it hasn't answered by now it never will. */
const TIMEOUT_MS = 30_000;
/** Don't re-ask for a given profile more often than this. */
const MIN_INTERVAL_MS = 60_000;

const lastRun = new Map<string, number>();

const inFlight = new Map<string, Promise<UsageReport | null>>();
const pending = new Map<string, ReturnType<typeof setTimeout>>();

/** Ignore hooks, uncorrelated replies and token costs. Only plan windows measure quota. */
export function parseUsageResponse(
	out: string,
	requestId?: string,
): UsageReport | null {
	let text: string | undefined;
	for (const line of out.split("\n")) {
		if (!line.trim()) continue;
		try {
			const event = JSON.parse(line);
			if (
				requestId &&
				event?.type === "control_response" &&
				event.response?.request_id === requestId &&
				event.response.subtype === "success"
			) {
				return parsePlanUsage(event.response.response);
			}
			if (
				!requestId &&
				event?.type === "result" &&
				!event.is_error &&
				typeof event.result === "string"
			)
				text = event.result;
		} catch {
			/* A non-JSON line does not invalidate a later response. */
		}
	}
	return text ? parseUsageReport(text) : null;
}

/** Use the same native executable and account as the pane, including Windows npm installs. */
function probeUsage(
	configDir: string,
	structured: boolean,
): Promise<UsageReport | null> {
	return new Promise((resolve) => {
		const requestId = structured ? randomUUID() : undefined;
		const input = requestId
			? {
					type: "control_request",
					request_id: requestId,
					request: { subtype: "get_usage" },
				}
			: {
					type: "user",
					message: {
						role: "user",
						content: [{ type: "text", text: "/usage" }],
					},
				};
		let child: ReturnType<typeof spawn>;
		try {
			const cli = resolveNativeClaude();
			child = spawn(
				cli.command,
				[
					...cli.args,
					"--print",
					"--input-format",
					"stream-json",
					"--output-format",
					"stream-json",
					"--verbose",
					"--no-session-persistence",
				],
				{
					stdio: ["pipe", "pipe", "ignore"],
					shell: false,
					windowsHide: true,
					env: { ...process.env, ...cli.env, CLAUDE_CONFIG_DIR: configDir },
				},
			);
		} catch {
			resolve(null);
			return;
		}
		const timer = setTimeout(() => {
			child.kill();
			resolve(null);
		}, TIMEOUT_MS);
		let out = "";
		child.stdout?.setEncoding("utf8");
		child.stdout?.on("data", (chunk: string) => {
			out += chunk;
		});
		child.on("error", () => {
			clearTimeout(timer);
			resolve(null);
		});
		child.on("close", () => {
			clearTimeout(timer);
			resolve(parseUsageResponse(out, requestId));
		});
		child.stdin?.on("error", () => resolve(null));
		child.stdin?.end(`${JSON.stringify(input)}\n`);
	});
}

async function runUsage(
	configDir: string,
	preferText: boolean,
): Promise<UsageReport | null> {
	// A manual /usage also asks for the CLI's activity breakdown. Keep it when provided.
	if (preferText) {
		const text = await probeUsage(configDir, false);
		if (text?.session || text?.week) return text;
		return (await probeUsage(configDir, true)) ?? text;
	}
	// Older versions have only the slash command.
	return (await probeUsage(configDir, true)) ?? probeUsage(configDir, false);
}

/** Older text snapshots wrote a reset label even when the week belonged to one model. */
function isUnverifiedTextWeek(week: unknown): boolean {
	return (
		typeof week === "object" &&
		week !== null &&
		"resets_label" in week &&
		!("scope" in week && week.scope === "all_models")
	);
}

/** Update the observed windows while preserving other data from the profile's status line. */
export function persistProfileUsage(
	configDir: string,
	report: UsageReport,
	now: number,
): void {
	const snapshot = toQuotaSnapshot(report, now);
	const modelOnlyWeek = report.hasModelSpecificWeek && !report.week;
	if (!snapshot && !modelOnlyWeek) return;
	const path = join(configDir, "cache", "rate-limits.json");
	try {
		let existing: Record<string, unknown> = {};
		try {
			const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
			if (parsed && typeof parsed === "object") {
				existing = parsed as Record<string, unknown>;
			}
		} catch {
			// No prior file is the common case — that's the bug being fixed.
		}
		// A slow probe must not overwrite a more recent status line from a live turn.
		if (typeof existing.updatedAt === "number" && existing.updatedAt > now)
			return;
		const merge = (key: "five_hour" | "seven_day", next: unknown) => {
			if (!next) return existing[key];
			const prior = existing[key];
			// Order matters: `next` wins, INCLUDING a null resets_at. Letting a
			// prior epoch survive is how a countdown ends up reading "resets now"
			// beside a percentage from a window that closed hours ago.
			return prior && typeof prior === "object"
				? { ...(prior as object), ...(next as object) }
				: next;
		};
		let week = existing.seven_day;
		if (snapshot?.seven_day) {
			week = merge("seven_day", { ...snapshot.seven_day, scope: "all_models" });
		} else if (modelOnlyWeek && isUnverifiedTextWeek(week)) {
			week = null;
		} else if (!snapshot) {
			return;
		}
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(
			path,
			JSON.stringify(
				{
					...existing,
					five_hour: merge("five_hour", snapshot?.five_hour),
					seven_day: week,
					updatedAt: now,
				},
				null,
				2,
			),
			"utf8",
		);
	} catch {
		// A read-only config dir shouldn't take down the refresh; the caller still
		// gets the parsed report to render.
	}
}

/**
 * Refresh one profile. Returns the report even when persisting failed, so a
 * caller rendering a dialog still has something to show.
 */
export async function refreshProfileUsage(
	configDir: string,
	options: { force?: boolean; now?: number; preferText?: boolean } = {},
): Promise<UsageReport | null> {
	const now = options.now ?? Date.now();
	const active = inFlight.get(configDir);
	if (active) return active;
	const previous = lastRun.get(configDir);
	if (!options.force && previous && now - previous < MIN_INTERVAL_MS) {
		return null;
	}
	lastRun.set(configDir, now);

	clearTimeout(pending.get(configDir));
	pending.delete(configDir);
	const task = runUsage(configDir, options.preferText ?? false)
		.then((report) => {
			if (report) persistProfileUsage(configDir, report, now);
			return report;
		})
		.finally(() => inFlight.delete(configDir));
	inFlight.set(configDir, task);
	return task;
}

/** Keep the last refresh after short turns, even when the pane has since unmounted. */
export function scheduleProfileUsageRefresh(configDir: string) {
	if (pending.has(configDir)) return;
	const delay = Math.max(
		0,
		(lastRun.get(configDir) ?? 0) + MIN_INTERVAL_MS - Date.now(),
	);
	const timer = setTimeout(() => {
		pending.delete(configDir);
		void refreshProfileUsage(configDir).catch(() => null);
	}, delay);
	timer.unref?.();
	pending.set(configDir, timer);
}

export interface ProfileLimits {
	fiveHourPercent: number | null;
	fiveHourResets: string | null;
	weeklyPercent: number | null;
	weeklyResets: string | null;
	updatedAt: number | null;
}

/** Exact timestamps for scheduling; display labels are never parsed back. */
export function readProfileQuotaReset(
	configDir: string,
	now = Date.now(),
): number | null {
	try {
		const snapshot = JSON.parse(
			readFileSync(join(configDir, "cache", "rate-limits.json"), "utf8"),
		);
		return latestQuotaReset(
			[snapshot.five_hour, snapshot.seven_day].map((window) => ({
				used:
					typeof window?.used_percentage === "number"
						? window.used_percentage
						: null,
				reset: resetEpochMs(window?.resets_at),
			})),
			now,
		);
	} catch {
		return null;
	}
}

/**
 * Read a profile's stored limits WITHOUT spawning anything.
 *
 * The refresh above writes this file; this just reads it back, so a caller that
 * wants to render the numbers doesn't pay for a process. Returns nulls rather
 * than throwing when the file isn't there yet — that's the normal state for an
 * account that hasn't been used.
 */
export function readProfileLimits(configDir: string): ProfileLimits {
	const empty: ProfileLimits = {
		fiveHourPercent: null,
		fiveHourResets: null,
		weeklyPercent: null,
		weeklyResets: null,
		updatedAt: null,
	};
	try {
		const parsed: unknown = JSON.parse(
			readFileSync(join(configDir, "cache", "rate-limits.json"), "utf8"),
		);
		if (!parsed || typeof parsed !== "object") return empty;
		const record = parsed as Record<string, unknown>;
		// Resolved against NOW, not read verbatim: a window past its reset moment
		// has rolled over, and reporting the previous window's percentage is how
		// the strip came to show "53% used" an hour after it reset.
		const now = Date.now();
		const fiveHour = resolveUsageWindow(record.five_hour, now);
		const weekly = resolveUsageWindow(record.seven_day, now);
		return {
			fiveHourPercent: fiveHour?.usedPercent ?? null,
			fiveHourResets: fiveHour?.resetsLabel ?? null,
			weeklyPercent: weekly?.usedPercent ?? null,
			weeklyResets: weekly?.resetsLabel ?? null,
			updatedAt: typeof record.updatedAt === "number" ? record.updatedAt : null,
		};
	} catch {
		return empty;
	}
}

/**
 * Refresh every profile that has finished its CLI login. Unauthenticated ones
 * are skipped: `/usage` there would prompt for a login rather than answer, and
 * the spawn would hang until the timeout for nothing.
 */
export async function refreshAllProfileUsage(force = false): Promise<void> {
	const profiles = listClaudeProfiles().filter((p) => p.ready);
	await Promise.all(
		profiles.map((profile) =>
			refreshProfileUsage(profile.configDir, { force }).catch(() => null),
		),
	);
}

/** How often to re-ask every account while the app is running. */
const TICK_INTERVAL_MS = 10 * 60_000;

let ticker: ReturnType<typeof setInterval> | null = null;
let tickInFlight = false;

/** Refresh idle accounts through Claude Code. Sidebar polling itself only reads disk. */
export function startUsageRefreshTicker(): void {
	if (ticker) return;

	const tick = () => {
		// A slow or hung CLI must not stack refreshes on top of each other.
		if (tickInFlight) return;
		tickInFlight = true;
		void refreshAllProfileUsage(true)
			.catch(() => null)
			.finally(() => {
				tickInFlight = false;
			});
	};

	// Immediately, not in ten minutes: the numbers on screen at launch are
	// whatever was true when the app last closed, which can be days old.
	tick();
	ticker = setInterval(tick, TICK_INTERVAL_MS);
	// Never let a pending tick be the reason the process won't exit.
	ticker.unref?.();
}

export function stopUsageRefreshTicker(): void {
	for (const timer of pending.values()) clearTimeout(timer);
	pending.clear();
	if (!ticker) return;
	clearInterval(ticker);
	ticker = null;
}
