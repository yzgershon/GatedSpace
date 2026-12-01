import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseUsageReport } from "shared/claude-session/usage-report";
import { persistProfileUsage, readProfileLimits } from "./usage-refresh";

describe("weekly usage in a Claude profile", () => {
	let profile: string;
	let cacheFile: string;
	const fable = "Current week (Fable): 12% used · resets Monday";
	const allModels = "Current week (all models): 64% used · resets Friday";
	const oldTextWindow = {
		used_percentage: 12,
		resets_label: "Monday",
		resets_at: null,
	};
	const fiveHour = { used_percentage: 25, resets_label: "tonight" };
	const modelWindow = { used_percentage: 12, resets_at: null };

	beforeEach(() => {
		profile = mkdtempSync(join(tmpdir(), "gatedspace-claude-usage-"));
		mkdirSync(join(profile, "cache"));
		cacheFile = join(profile, "cache", "rate-limits.json");
	});

	afterEach(() => {
		rmSync(profile, { recursive: true, force: true });
	});

	function seed(weekly: object) {
		writeFileSync(
			cacheFile,
			JSON.stringify({
				seven_day: weekly,
				five_hour: fiveHour,
				seven_day_fable: modelWindow,
				plan: "max",
				updatedAt: 1,
			}),
		);
	}

	test("a refresh corrects an old Fable reading and a partial refresh keeps the verified total", () => {
		seed(oldTextWindow);
		persistProfileUsage(
			profile,
			parseUsageReport([allModels, fable].join("\n")),
			2,
		);
		expect(readProfileLimits(profile)).toMatchObject({
			weeklyPercent: 64,
			weeklyResets: "Friday",
			fiveHourPercent: 25,
		});

		const partial = ["Current session: 8% used · resets soon", fable].join(
			"\n",
		);
		persistProfileUsage(profile, parseUsageReport(partial), 3);
		expect(readProfileLimits(profile)).toMatchObject({
			weeklyPercent: 64,
			weeklyResets: "Friday",
			fiveHourPercent: 8,
		});
	});

	test("a model-only refresh clears an unverified legacy text reading", () => {
		seed(oldTextWindow);
		persistProfileUsage(profile, parseUsageReport(fable), 2);
		expect(readProfileLimits(profile)).toMatchObject({
			weeklyPercent: null,
			weeklyResets: null,
			fiveHourPercent: 25,
		});
		expect(JSON.parse(readFileSync(cacheFile, "utf8"))).toMatchObject({
			five_hour: fiveHour,
			seven_day_fable: modelWindow,
			plan: "max",
		});
	});

	test("a model-only refresh preserves Claude's native seven-day window", () => {
		seed({
			used_percentage: 53,
			resets_at: Math.floor(Date.now() / 1000) + 86_400,
		});
		const original = readFileSync(cacheFile, "utf8");
		persistProfileUsage(profile, parseUsageReport(fable), 2);
		expect(readFileSync(cacheFile, "utf8")).toBe(original);
		expect(readProfileLimits(profile).weeklyPercent).toBe(53);
	});

	test("a model-only report on a fresh profile does not create a weekly reading", () => {
		persistProfileUsage(profile, parseUsageReport(fable), 2);
		expect(existsSync(cacheFile)).toBe(false);
		expect(readProfileLimits(profile).weeklyPercent).toBeNull();
	});
});
