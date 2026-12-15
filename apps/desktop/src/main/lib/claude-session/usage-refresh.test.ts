import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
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
import * as native from "./resolve-native";
import {
	parseUsageResponse,
	persistProfileUsage,
	readProfileLimits,
	refreshProfileUsage,
} from "./usage-refresh";

describe("usage in a Claude profile", () => {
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

	function response(limits: unknown, id = "usage") {
		return JSON.stringify({
			type: "control_response",
			response: {
				subtype: "success",
				request_id: id,
				response: { rate_limits_available: !!limits, rate_limits: limits },
			},
		});
	}
	test("uses structured plan data from the right request, keeping percentage units and the exact reset", () => {
		const now = Date.now();
		const reset = Math.floor(now / 1000) + 900;
		const rate = {
			utilization: 38,
			resets_at: new Date(reset * 1000).toISOString(),
		};
		const report = parseUsageResponse(
			[
				"unrelated",
				response({ five_hour: { ...rate, utilization: 0 } }, "other"),
				response({
					five_hour: rate,
					seven_day: { ...rate, utilization: 64 },
					seven_day_fable: { ...rate, utilization: 12 },
				}),
			].join("\n"),
			"usage",
		);
		if (!report) throw new Error("Expected a usage report");
		persistProfileUsage(profile, report, now);
		expect(readProfileLimits(profile)).toMatchObject({
			fiveHourPercent: 38,
			weeklyPercent: 64,
		});
		expect(
			JSON.parse(readFileSync(cacheFile, "utf8")).five_hour.resets_at,
		).toBe(reset);
		expect(parseUsageReport(report.raw).session?.usedPercent).toBe(38);
	});
	test("does not turn absent limits, wrong IDs, invalid percentages or model quotas into plan usage", () => {
		for (const raw of [
			response(null),
			response({
				five_hour: { utilization: null },
				seven_day_fable: { utilization: 52 },
			}),
			response({ five_hour: { utilization: 101 } }),
			response({ five_hour: { utilization: 20 } }, "other"),
			JSON.stringify({ type: "result", result: "Estimated cost: $0.00" }),
		]) {
			expect(parseUsageResponse(raw, "usage")).toBeNull();
		}
	});
	test("preserves real zero and supports legacy command results", () => {
		expect(
			parseUsageResponse(
				response({ five_hour: { utilization: 0, resets_at: null } }),
				"usage",
			)?.session?.usedPercent,
		).toBe(0);
		expect(
			parseUsageResponse(JSON.stringify({ type: "result", result: allModels }))
				?.week?.usedPercent,
		).toBe(64);
	});
	test("a delayed refresh cannot replace newer status-line readings", () => {
		seed(modelWindow);
		persistProfileUsage(
			profile,
			parseUsageReport("Current session: 0% used · resets later"),
			0,
		);
		expect(readProfileLimits(profile).fiveHourPercent).toBe(25);
	});
	test.each([
		"structured",
		"legacy",
	])("queries the pane CLI with its profile, without persisting transcripts (%s)", async (mode) => {
		const fixture = join(profile, "usage-client.cjs");
		const calls = join(profile, "calls.log");
		writeFileSync(
			fixture,
			`
const fs = require("node:fs");
const input = JSON.parse(fs.readFileSync(0, "utf8"));
if (process.env.CLAUDE_CONFIG_DIR !== __dirname || !process.argv.includes("--no-session-persistence")) process.exit(1);
fs.appendFileSync(__dirname + "/calls.log", input.request?.subtype ?? input.message.content[0].text);
const supports = process.argv[2] === "structured";
const reply = input.type === "control_request" ? {
 type: "control_response",
 response: {
  request_id: input.request_id, subtype: supports ? "success" : "error",
  response: {rate_limits_available: true, rate_limits: {five_hour: {utilization: 47, resets_at: null}}}
 }
} : {type: "result", result: "Current session: 33% used · resets later"};
console.log(JSON.stringify(reply));
 `,
		);
		const resolve = spyOn(native, "resolveNativeClaude").mockReturnValue({
			command: process.execPath,
			args: [fixture, mode],
			env: {},
		});
		try {
			await Promise.all([
				refreshProfileUsage(profile),
				refreshProfileUsage(profile, { force: true }),
			]);
			expect(readProfileLimits(profile).fiveHourPercent).toBe(
				mode === "structured" ? 47 : 33,
			);
			expect(readFileSync(calls, "utf8")).toBe(
				mode === "structured" ? "get_usage" : "get_usage/usage",
			);
		} finally {
			resolve.mockRestore();
		}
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
