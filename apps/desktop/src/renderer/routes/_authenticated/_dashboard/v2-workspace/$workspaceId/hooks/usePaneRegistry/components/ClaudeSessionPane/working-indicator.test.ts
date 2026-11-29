import { describe, expect, it, test } from "bun:test";
import {
	ERASE_MS,
	formatElapsed,
	formatThought,
	formatTokens,
	PHRASE_MS,
	phraseAt,
	TYPE_MS,
	typingFrame,
	WORD_GAP_MS,
	WORKING_PHRASES,
} from "./working-indicator";

describe("phraseAt", () => {
	test("holds one phrase for its whole window", () => {
		expect(phraseAt(0, 0)).toBe(phraseAt(PHRASE_MS - 1, 0));
	});

	test("moves on at the window boundary", () => {
		expect(phraseAt(PHRASE_MS, 0)).not.toBe(phraseAt(0, 0));
	});

	test("the offset shifts which phrase, so two panes don't chant together", () => {
		expect(phraseAt(0, 0)).not.toBe(phraseAt(0, 1));
	});

	test("wraps past the end of the list rather than running out", () => {
		expect(phraseAt(PHRASE_MS * WORKING_PHRASES.length, 0)).toBe(
			phraseAt(0, 0),
		);
	});
});

describe("typingFrame", () => {
	test("inserts one whole character at each keystroke", () => {
		const word = phraseAt(0, 0);
		for (let i = 0; i < word.length; i++) {
			const tick = i * TYPE_MS;
			expect(typingFrame(tick, 0)).toEqual({
				text: word.slice(0, i),
				holding: false,
				nextIn: TYPE_MS,
			});
			expect(typingFrame(tick + TYPE_MS - 1, 0).text).toBe(word.slice(0, i));
		}
	});
	test("holds the complete word, backspaces it and leaves a beat before the next word", () => {
		for (const [offset, word] of WORKING_PHRASES.entries()) {
			const done = word.length * TYPE_MS;
			const eraseAt = PHRASE_MS - WORD_GAP_MS - word.length * ERASE_MS;
			expect(typingFrame(done, offset)).toEqual({
				text: word,
				holding: true,
				nextIn: eraseAt - done,
			});
			expect(typingFrame(eraseAt - 1, offset).text).toBe(word);
			for (let i = 0; i < word.length; i++) {
				expect(typingFrame(eraseAt + i * ERASE_MS, offset)).toEqual({
					text: word.slice(0, word.length - i - 1),
					holding: false,
					nextIn: ERASE_MS,
				});
			}
			expect(typingFrame(PHRASE_MS - 1, offset)).toEqual({
				text: "",
				holding: false,
				nextIn: 1,
			});
			expect(typingFrame(PHRASE_MS + TYPE_MS, offset).text).toBe(
				phraseAt(PHRASE_MS, offset).slice(0, 1),
			);
		}
	});
});

describe("formatElapsed", () => {
	test("seconds under a minute", () => {
		expect(formatElapsed(0)).toBe("0s");
		expect(formatElapsed(3_400)).toBe("3s");
	});

	test("rounds down, so it never claims time that hasn't passed", () => {
		expect(formatElapsed(1_999)).toBe("1s");
		expect(formatElapsed(59_999)).toBe("59s");
	});

	test("minutes and seconds", () => {
		expect(formatElapsed(60_000)).toBe("1m");
		expect(formatElapsed(90_000)).toBe("1m 30s");
	});

	test("drops the seconds when they're zero", () => {
		expect(formatElapsed(120_000)).toBe("2m");
	});

	test("hours, for the sessions that earn them", () => {
		expect(formatElapsed(3_600_000)).toBe("1h");
		expect(formatElapsed(3_600_000 + 300_000)).toBe("1h 5m");
	});
});

describe("formatThought", () => {
	test("under a second reads as a moment, not a broken timer", () => {
		expect(formatThought(0)).toBe("a moment");
		expect(formatThought(999)).toBe("a moment");
	});

	test("a second and over gets the real number", () => {
		expect(formatThought(1_000)).toBe("1s");
		expect(formatThought(12_400)).toBe("12s");
	});

	test("long thoughts still read in minutes", () => {
		expect(formatThought(90_000)).toBe("1m 30s");
	});
});

describe("formatTokens", () => {
	it("is exact below a thousand", () => {
		expect(formatTokens(0)).toBe("0");
		expect(formatTokens(847)).toBe("847");
		expect(formatTokens(999)).toBe("999");
	});

	it("switches to thousands with one decimal", () => {
		expect(formatTokens(1000)).toBe("1.0k");
		expect(formatTokens(1234)).toBe("1.2k");
		expect(formatTokens(45_600)).toBe("45.6k");
	});

	it("keeps the trailing zero so the line does not change width", () => {
		// "2k" and "2.1k" alternating would make the whole row twitch as the
		// count climbs, which is worse than the extra character.
		expect(formatTokens(2000)).toBe("2.0k");
	});

	it("rounds rather than truncates", () => {
		expect(formatTokens(1950)).toBe("2.0k");
	});

	it("switches again at a million", () => {
		expect(formatTokens(1_500_000)).toBe("1.5M");
	});

	it("never shows a negative", () => {
		// Guards against a subtraction going the wrong way upstream.
		expect(formatTokens(-5)).toBe("0");
	});
});
