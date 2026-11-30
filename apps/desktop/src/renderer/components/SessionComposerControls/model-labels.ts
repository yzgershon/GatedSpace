interface ModelOption {
	id: string;
	name: string;
}

function shortLabel(name: string) {
	const versionFirst =
		/^gpt[- ](\d+(?:\.\d+)?)[- ](astra|sol|terra|luna)\b(.*)$/i.exec(name) ??
		/^gemini[- ](\d+(?:\.\d+)?)[- ](hydrogen|neon|flash|pro)\b(.*)$/i.exec(
			name,
		);
	if (versionFirst) {
		const [, version, family, suffix] = versionFirst;
		return `${family[0].toUpperCase()}${family.slice(1).toLowerCase()} ${version}${suffix}`;
	}
	// Early Claude IDs put the version before the family, e.g. claude-3-5-sonnet.
	const familyFirst = name.replace(
		/^claude-(\d+)(?:-(\d+))?-(opus|sonnet|haiku|fable)\b/i,
		(_, major, minor, family) =>
			`${family} ${major}${minor ? `.${minor}` : ""}`,
	);
	const claude = /^(?:claude[- ])?(opus|sonnet|haiku|fable)\b(.*)$/i.exec(
		familyFirst,
	);
	if (claude) {
		const [, family, suffix] = claude;
		const version = suffix
			.replace(/-\d{8}(?=$|\[)/, "")
			.replace(/^[- ](\d+)-(\d+)\b/, " $1.$2")
			.replace(/^-(?=\d)/, " ")
			.replace(/\s*\(thinking\)$/i, "")
			.replace(/\s*(?:\[1m\]|\(1m(?: context)?\))$/i, " · 1M");
		return family[0].toUpperCase() + family.slice(1).toLowerCase() + version;
	}
	return /^default \(recommended\)$/i.test(name) ? "Default" : name;
}

/** Shorten display names only. Two choices in the same catalog must remain distinct. */
export function sessionModelOptions(models: ModelOption[]) {
	const choices = models.map(({ id, name }) => ({
		id,
		name: name || id,
		label: shortLabel(name || id),
	}));
	const labels = new Set<string>();
	const repeated = new Set<string>();
	for (const { label } of choices) {
		if (labels.has(label)) repeated.add(label);
		labels.add(label);
	}
	return choices.map((choice) => {
		if (!repeated.has(choice.label)) return choice;
		const sameName = choices.some(
			(other) => other.id !== choice.id && other.name === choice.name,
		);
		return { ...choice, label: sameName ? choice.id : choice.name };
	});
}
