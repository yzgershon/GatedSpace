import { expect, test } from "bun:test";
import { sessionModelOptions } from "./model-labels";

test("short model names preserve versions, context variants and provider IDs", () => {
	const names = [
		"GPT-6.2-Astra",
		"gpt-6-astra",
		"GPT-6.1 Terra",
		"Claude Opus 4.6 (Thinking)",
		"sonnet[1m]",
		"Gemini 4 Hydrogen",
		"Gemini 3.8 Flash",
		"GPT-OSS 120B (Medium)",
		"Custom model",
	];
	const choices = sessionModelOptions(
		names.map((name, i) => ({ name, id: String(i) })),
	);
	expect(choices.map((choice) => choice.label)).toEqual([
		"Astra 6.2",
		"Astra 6",
		"Terra 6.1",
		"Opus 4.6",
		"Sonnet · 1M",
		"Hydrogen 4",
		"Flash 3.8",
		"GPT-OSS 120B (Medium)",
		"Custom model",
	]);
	expect(choices.map((choice) => choice.id)).toEqual(
		names.map((_, i) => String(i)),
	);
});

test("variants with the same short name stay distinguishable", () => {
	const options = sessionModelOptions([
		{ id: "standard", name: "Claude Opus 4.6" },
		{ id: "thinking", name: "Claude Opus 4.6 (Thinking)" },
		{ id: "private-one", name: "Private" },
		{ id: "private-two", name: "Private" },
	]);
	expect(new Set(options.map((option) => option.label)).size).toBe(4);
});

test("older saved Claude model IDs display their family, version and extended context", () => {
	const ids = ["claude-3-5-sonnet-20241022", "claude-opus-4-6[1m]"];
	expect(
		sessionModelOptions(ids.map((id) => ({ id, name: id }))).map(
			(choice) => choice.label,
		),
	).toEqual(["Sonnet 3.5", "Opus 4.6 · 1M"]);
});
