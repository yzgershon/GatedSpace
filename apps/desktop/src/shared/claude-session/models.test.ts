import { describe, expect, test } from "bun:test";
import { parseModelReport } from "./context-report";
import {
	claudeModelChoices,
	claudePaneModel,
	claudePickerModel,
	DEFAULT_CLAUDE_MODEL,
	parseClaudeModels,
} from "./models";

describe("Claude runtime model choices", () => {
	test("new panes launch 5.6 by full ID, honoring explicit choices and presets", () => {
		for (const id of [undefined, "", "Claude", "default", "<synthetic>"]) {
			expect(claudePaneModel(id)).toBe("claude-opus-5-6");
			expect(claudePickerModel(id).id).toBe(DEFAULT_CLAUDE_MODEL);
		}
		expect(claudePaneModel("sonnet", ["--model", "haiku"])).toBe("sonnet");
		expect(claudePaneModel(undefined, ["--model", "haiku"])).toBe("haiku");
		expect(claudePaneModel("", ["--model=other"])).toBe("other");
		expect(claudePaneModel(undefined, ["--model", "--verbose"])).toBe(
			DEFAULT_CLAUDE_MODEL,
		);
	});
	test("init IDs and catalog aliases select the same real option without generic choices", () => {
		const catalog = parseClaudeModels([
			{
				value: "default",
				displayName: "Default (recommended)",
				resolvedModel: "claude-sonnet-5-6",
			},
			{ value: "Claude", displayName: "Claude" },
			{
				value: "opus",
				displayName: "Opus 5.6",
				resolvedModel: "claude-opus-5-6",
			},
			{
				value: "sonnet",
				displayName: "Sonnet 5.6",
				resolvedModel: "claude-sonnet-5-6",
			},
		]);
		for (const model of [undefined, "Claude", DEFAULT_CLAUDE_MODEL, "opus"]) {
			const picker = claudePickerModel(model, catalog);
			expect(picker.id).toBe("opus");
			expect(picker.choices.map((row) => row.label)).toEqual([
				"Opus 5.6",
				"Sonnet 5.6",
			]);
		}
		expect(claudePickerModel("claude-sonnet-5-6", catalog).id).toBe("sonnet");
		expect(claudePickerModel("default", catalog).id).toBe("sonnet");
		expect(
			claudePickerModel(undefined, [
				{
					id: "opus",
					label: "Opus 5.5",
					description: "",
					resolvedModel: "claude-opus-5-5",
				},
			]).id,
		).toBe(DEFAULT_CLAUDE_MODEL);
	});
	test("an alias with no version in its name shows the resolved ID and retains its command", () => {
		const catalog = parseClaudeModels([
			{ value: "opus", resolvedModel: "claude-opus-5-6" },
			{
				value: "sonnet",
				displayName: "Claude Sonnet",
				resolvedModel: "claude-sonnet-5-5",
			},
			{ value: "haiku", displayName: "Claude", resolvedModel: "default" },
		]);
		const picker = claudePickerModel(undefined, catalog);
		expect(picker.id).toBe("opus");
		expect(picker.choices.map(({ id, label }) => [id, label])).toEqual([
			["opus", "claude-opus-5-6"],
			["sonnet", "claude-sonnet-5-5"],
			["haiku", "haiku"],
		]);
	});
	test("preserves future versions and account restrictions instead of adding built-in choices", () => {
		const catalog = parseClaudeModels([
			{
				value: "claude-future-model",
				displayName: "Future model",
				description: "Provided by runtime",
			},
		]);
		expect(claudeModelChoices(null, catalog)).toEqual([
			{
				id: "claude-future-model",
				label: "Future model",
				description: "Provided by runtime",
			},
		]);
	});
	test("ignores malformed metadata, deduplicates IDs and never exposes extra response fields", () => {
		expect(
			parseClaudeModels([
				null,
				{},
				{ value: "" },
				{ value: "fable", account: "private" },
				{ value: "fable" },
			]),
		).toEqual([{ id: "fable", label: "fable", description: "" }]);
		expect(parseClaudeModels(null)).toEqual([]);
	});
	test("slash-command discovery offers unknown IDs as real choices", () => {
		const report = parseModelReport(
			"Current model: Fable 5.2\nAvailable: fable, claude-new-model, opus[1m], or a full model ID.",
		);
		expect(claudeModelChoices(report).map((model) => model.id)).toEqual([
			"fable",
			"claude-new-model",
			"opus[1m]",
		]);
	});
	test("offline fallback includes Fable and retains the established aliases", () => {
		expect(claudeModelChoices().map((model) => model.id)).toContain("fable");
	});
});
