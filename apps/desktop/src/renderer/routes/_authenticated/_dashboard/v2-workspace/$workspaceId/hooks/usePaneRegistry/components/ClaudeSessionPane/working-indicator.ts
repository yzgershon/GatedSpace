/**
 * Gerunds, because "Loading…" tells you nothing you didn't know. The list is
 * long so a session doesn't visibly loop, and every entry is unmistakably a
 * machine being whimsical rather than a machine reporting a state — nobody
 * should read "Simmering" and wonder which phase that is.
 */
export const WORKING_PHRASES = [
	"Actioning",
	"Baking",
	"Booping",
	"Brewing",
	"Channelling",
	"Computing",
	"Conjuring",
	"Cooking",
	"Crafting",
	"Deliberating",
	"Determining",
	"Effecting",
	"Finagling",
	"Forging",
	"Generating",
	"Hatching",
	"Herding",
	"Hustling",
	"Ideating",
	"Inferring",
	"Manifesting",
	"Marinating",
	"Moseying",
	"Mulling",
	"Musing",
	"Mustering",
	"Noodling",
	"Percolating",
	"Pondering",
	"Processing",
	"Puttering",
	"Reticulating",
	"Ruminating",
	"Schlepping",
	"Shucking",
	"Simmering",
	"Spinning",
	"Stewing",
	"Synthesizing",
	"Tinkering",
	"Transmuting",
	"Unfurling",
	"Vibing",
	"Whirring",
	"Working",
] as const;

/** How long one phrase stays before the next types in. */
export const PHRASE_MS = 5_000;
/** How fast the phrase types itself in, per character. */
export const TYPE_MS = 84;
export const ERASE_MS = 52;
export const WORD_GAP_MS = 160;

/**
 * Which phrase is showing, walking the list from a per-session offset so two
 * panes running at once don't chant in unison.
 */
export function phraseAt(elapsedMs: number, offset: number): string {
	const step = Math.floor(elapsedMs / PHRASE_MS);
	const index = (offset + step) % WORKING_PHRASES.length;
	return WORKING_PHRASES[index] ?? WORKING_PHRASES[0];
}

/** The visible text and the delay until the next keystroke or phase change. */
export function typingFrame(elapsedMs: number, offset: number) {
	const word = phraseAt(elapsedMs, offset);
	const time = elapsedMs % PHRASE_MS;
	const eraseAt = PHRASE_MS - WORD_GAP_MS - word.length * ERASE_MS;
	if (time < word.length * TYPE_MS) {
		return {
			text: word.slice(0, Math.floor(time / TYPE_MS)),
			holding: false,
			nextIn: TYPE_MS - (time % TYPE_MS),
		};
	}
	if (time < eraseAt) {
		return { text: word, holding: true, nextIn: eraseAt - time };
	}
	if (time < PHRASE_MS - WORD_GAP_MS) {
		const erasing = time - eraseAt;
		return {
			text: word.slice(0, word.length - 1 - Math.floor(erasing / ERASE_MS)),
			holding: false,
			nextIn: ERASE_MS - (erasing % ERASE_MS),
		};
	}
	return { text: "", holding: false, nextIn: PHRASE_MS - time };
}

/**
 * How long a finished thought took, in past tense.
 *
 * Under a second it says "a moment" rather than "0s": the number is accurate,
 * but "Thought for 0s" reads as a broken timer rather than a fast answer, and
 * the whole point of the line is to explain a pause that was worth noticing.
 */
export function formatThought(elapsedMs: number): string {
	return elapsedMs < 1000 ? "a moment" : formatElapsed(elapsedMs);
}

/**
 * The token count beside the timer, the way Claude Code writes it: exact up to
 * a thousand, then one decimal place.
 *
 * Rounded rather than truncated, so 1_950 reads as 2.0k rather than 1.9k, and
 * the trailing ".0" is kept — a figure that alternates between "2k" and "2.1k"
 * changes width as it climbs, and the line twitches.
 */
export function formatTokens(tokens: number): string {
	if (tokens < 1000) return String(Math.max(0, Math.round(tokens)));
	// Rounded through an integer rather than with toFixed, which inherits binary
	// float error at the boundary: (1950/1000).toFixed(1) is "1.9", because 1.95
	// is not exactly representable and lands just below the tie.
	const oneDecimal = (value: number) =>
		(Math.round(value * 10) / 10).toFixed(1);
	if (tokens < 1_000_000) return `${oneDecimal(tokens / 1000)}k`;
	return `${oneDecimal(tokens / 1_000_000)}M`;
}

export function formatElapsed(elapsedMs: number): string {
	const seconds = Math.floor(elapsedMs / 1000);
	if (seconds < 60) return `${seconds}s`;
	const minutes = Math.floor(seconds / 60);
	const rest = seconds % 60;
	if (minutes < 60) return rest === 0 ? `${minutes}m` : `${minutes}m ${rest}s`;
	const hours = Math.floor(minutes / 60);
	const restMinutes = minutes % 60;
	return restMinutes === 0 ? `${hours}h` : `${hours}h ${restMinutes}m`;
}
