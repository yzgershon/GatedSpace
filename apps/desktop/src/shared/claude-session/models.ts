import {
	MODEL_CHOICES,
	type ModelChoice,
	type ModelReport,
} from "./context-report";

export interface ClaudeModelChoice extends ModelChoice {
	resolvedModel?: string;
}

export const DEFAULT_CLAUDE_MODEL = "claude-opus-5-6";

function concreteModel(value?: string) {
	const id = value?.trim();
	return id && !/^(claude|default(?: \(recommended\))?|<synthetic>)$/i.test(id)
		? id
		: undefined;
}

/** The pane owns --model. Respect an explicit pane or preset choice first. */
export function claudePaneModel(model?: string, args: readonly string[] = []) {
	const index = args.findIndex(
		(arg) => arg === "--model" || arg.startsWith("--model="),
	);
	const preset =
		index < 0
			? undefined
			: args[index] === "--model"
				? args[index + 1]
				: args[index].slice("--model=".length);
	return (
		concreteModel(model) ??
		(preset?.startsWith("-") ? undefined : concreteModel(preset)) ??
		DEFAULT_CLAUDE_MODEL
	);
}

/** Read only the public model metadata from Claude Code's initialize response. */
export function parseClaudeModels(value: unknown): ClaudeModelChoice[] {
	if (!Array.isArray(value)) return [];
	const seen = new Set<string>();
	return value.flatMap((row) => {
		if (!row || typeof row !== "object") return [];
		const { value: id, displayName, description, resolvedModel } = row;
		if (typeof id !== "string" || !id.trim() || seen.has(id)) return [];
		seen.add(id);
		return [
			{
				id,
				label:
					typeof displayName === "string" && displayName ? displayName : id,
				description: typeof description === "string" ? description : "",
				...(typeof resolvedModel === "string" ? { resolvedModel } : {}),
			},
		];
	});
}

/** Unknown models stay selectable; never turn new runtime entries into prose. */
export function claudeModelChoices(
	report?: ModelReport | null,
	catalog?: ClaudeModelChoice[],
): ClaudeModelChoice[] {
	if (catalog?.length)
		return catalog
			.filter(({ id }) => concreteModel(id))
			.map((row) => {
				// Some CLI versions return only a family name (or no display
				// name at all). Keep the alias for /model but show its version.
				const label = concreteModel(row.label);
				const resolved = concreteModel(row.resolvedModel);
				if (!label) return { ...row, label: resolved ?? row.id };
				if (
					resolved &&
					/\d/.test(resolved) &&
					/^(?:claude )?(opus|sonnet|haiku|fable)$/i.test(label)
				)
					return { ...row, label: resolved };
				return row;
			});
	if (!report?.available.length)
		return [
			{
				id: DEFAULT_CLAUDE_MODEL,
				label: "Opus 5.6",
				description: "Default for new sessions",
			},
			...MODEL_CHOICES.filter(({ id }) => id !== "opus" && concreteModel(id)),
		];
	return [...new Set(report.available)].filter(concreteModel).map(
		(id) =>
			MODEL_CHOICES.find((choice) => choice.id === id) ?? {
				id,
				label: id,
				description: "Available in Claude Code",
			},
	);
}

/** Claude's init reports full IDs, while its menu usually keys them by alias. */
export function claudePickerModel(
	model?: string,
	catalog?: ClaudeModelChoice[],
) {
	const current =
		concreteModel(model) ??
		(model?.toLowerCase() === "default"
			? concreteModel(
					catalog?.find((row) => row.id === "default")?.resolvedModel,
				)
			: undefined) ??
		DEFAULT_CLAUDE_MODEL;
	const choices = claudeModelChoices(null, catalog);
	const selected =
		choices.find((choice) => choice.id === current) ??
		choices.find((choice) => choice.resolvedModel === current);
	return { id: selected?.id ?? current, choices };
}
