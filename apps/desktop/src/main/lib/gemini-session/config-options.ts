import type { GeminiConfigOption } from "../../../shared/gemini-session";

interface Choice {
	value?: string;
	name?: string;
	options?: Choice[];
}
interface SelectOption {
	type?: string;
	category?: string;
	id?: string;
	name?: string;
	currentValue?: string;
	options?: Choice[];
}

export function personalModelControls(
	raw: SelectOption[] = [],
): GeminiConfigOption[] {
	return raw.flatMap((option) => {
		if (
			option.type !== "select" ||
			!option.id ||
			!["model", "thought_level", "thinking_level"].includes(
				option.category ?? option.id,
			)
		)
			return [];
		const options = (option.options ?? [])
			.flatMap((group) => group.options ?? [group])
			.flatMap((choice) =>
				typeof choice.value === "string"
					? [{ value: choice.value, name: choice.name || choice.value }]
					: [],
			);
		return options.length
			? [
					{
						id: option.id,
						name: option.name || option.id,
						currentValue: option.currentValue ?? "",
						options,
					},
				]
			: [];
	});
}
