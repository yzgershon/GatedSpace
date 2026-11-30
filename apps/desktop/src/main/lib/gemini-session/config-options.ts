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
		const category = option.category ?? option.id;
		if (
			option.type !== "select" ||
			!option.id ||
			(category !== "model" &&
				category !== "thought_level" &&
				category !== "thinking_level")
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
						kind: category === "model" ? "model" : "effort",
						name: option.name || option.id,
						currentValue: option.currentValue ?? "",
						options,
					},
				]
			: [];
	});
}
