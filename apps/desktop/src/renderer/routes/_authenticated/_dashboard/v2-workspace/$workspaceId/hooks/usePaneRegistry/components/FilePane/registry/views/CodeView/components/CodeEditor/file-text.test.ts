import { describe, expect, test } from "bun:test";
import { type ChangeSpec, EditorState } from "@codemirror/state";
import { FileText } from "./file-text";

function editor(source: string) {
	let state = EditorState.create({ doc: source });
	const file = new FileText(source);
	return (changes: ChangeSpec) => {
		const tx = state.update({ changes });
		state = tx.state;
		const saved = file.apply(tx.changes, tx.startState.doc);
		expect(saved.replaceAll(/\r\n?/g, "\n")).toBe(state.doc.toString());
		return saved;
	};
}

describe("file text in the workspace editor", () => {
	test("appending a laptop edit leaves every line of the desktop log intact", () => {
		const log = Array.from({ length: 49 }, (_, i) => `sample ${i}\r\n`).join(
			"",
		);
		const edit = editor(log);
		const end = log.length - 49;
		expect(edit({ from: end, insert: "saved" })).toBe(`${log}saved`);
		expect(edit({ from: end, to: end + 5 })).toBe(log);
	});

	for (const br of ["\r\n", "\n", "\r"]) {
		test(`a paste and an undo keep the file format ${JSON.stringify(br)}`, () => {
			const source = `\ufeff🪟${br}${br}end`;
			const state = EditorState.create({
				doc: source,
				selection: { anchor: 5 },
			});
			const file = new FileText(source);
			const tx = state.update(state.replaceSelection("a\r\nb\n"));
			expect(tx.state.selection.main.head).toBe(9);
			expect(file.apply(tx.changes, state.doc)).toBe(
				["\ufeff🪟", "", "a", "b", "end"].join(br),
			);
			expect(file.apply(tx.changes.invert(state.doc), tx.state.doc)).toBe(
				source,
			);
		});
	}

	test("multiple edits around mixed endings preserve untouched separators", () => {
		const edit = editor("a\r\nb\nc\rd\r\ne");
		expect(
			edit([
				{ from: 1, insert: "1" },
				{ from: 2, to: 3, insert: "second" },
				{ from: 6, to: 7 },
				{ from: 9, insert: "!" },
			]),
		).toBe("a1\r\nsecond\nc\r\r\ne!");
		expect(edit({ from: 0, to: 3, insert: "first\n" })).toBe(
			"first\r\nsecond\nc\r\r\ne!",
		);
	});

	test("removing the text between a CR and an LF keeps the empty line", () => {
		const edit = editor("a\rb\nc");
		expect(edit({ from: 2, to: 3 })).toBe("a\r\r\nc");
		expect(edit({ from: 3, insert: "-" })).toBe("a\r\r\n-c");
	});

	test("splitting and rejoining CRLF lines use editor positions", () => {
		const edit = editor("a\r\nb\r\nc");
		expect(edit({ from: 1, to: 2 })).toBe("ab\r\nc");
		expect(edit({ from: 1, insert: "\n" })).toBe("a\r\nb\r\nc");
		expect(edit({ from: 0, to: 5 })).toBe("");
		expect(edit({ from: 0, insert: "new\ntext" })).toBe("new\r\ntext");
	});
});
