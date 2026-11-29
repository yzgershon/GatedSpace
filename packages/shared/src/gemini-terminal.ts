/** Product-owned preset. A user-authored command can still target another CLI. */
export const GEMINI_TERMINAL = "gatedspace-gemini";
export const GEMINI_GOOGLE_AUTH = "oauth-personal";
export const GEMINI_CLI_GUIDE =
	"https://antigravity.google/docs/getting-started?tab=cli";

export function isLegacyGeminiCommand(command: string): boolean {
	return [
		"gemini",
		"gemini --approval-mode=auto_edit",
		"gemini --yolo",
	].includes(command.trim());
}

type TerminalRecipe = {
	command: string;
	args: string[];
	promptArgs: string[];
};

/** An old default can have an empty prompt suffix or the historic --yolo suffix. */
export function isLegacyGeminiRecipe(config: {
	command: string;
	args: readonly string[];
	promptArgs?: readonly string[];
}): boolean {
	return (
		isLegacyGeminiCommand([config.command, ...config.args].join(" ")) &&
		(!config.promptArgs?.length ||
			(config.promptArgs.length === 1 && config.promptArgs[0] === "--yolo"))
	);
}

export function upgradeGeminiPreset<
	T extends TerminalRecipe & { presetId: string },
>(config: T): Omit<T, keyof TerminalRecipe> & TerminalRecipe {
	if (config.presetId !== "gemini" || !isLegacyGeminiRecipe(config))
		return config;
	return { ...config, command: GEMINI_TERMINAL, args: [], promptArgs: ["-i"] };
}
