import type { ChangeSet, Text } from "@codemirror/state";

// CodeMirror counts every line break as one character. Apply its edits to
// the original text so a save never rewrites unrelated line endings, even
// for a file containing a mix of Windows and Unix endings.
export class FileText {
	private readonly lineBreak: string;

	constructor(public value: string) {
		this.lineBreak = value.match(/\r\n?|\n/)?.[0] ?? "\n";
	}

	apply(changes: ChangeSet, before: Text): string {
		const source = this.value;
		// For uniform CRLF, the editor already indexes every line. Avoid
		// scanning from the top of a large file on every keystroke.
		const pairs = source.length - before.length;
		let crlf =
			pairs > 0 && pairs < before.lines - 1 ? source.indexOf("\r\n") : -1;
		let extra = 0;
		const sourceOffset = (position: number) => {
			if (!pairs) return position;
			if (pairs === before.lines - 1)
				return position + before.lineAt(position).number - 1;
			// Mixed endings. iterChanges visits old positions in ascending order.
			while (crlf !== -1 && crlf < position + extra) {
				extra++;
				crlf = source.indexOf("\r\n", crlf + 2);
			}
			return position + extra;
		};

		let next = "";
		let cursor = 0;
		const append = (part: string) => {
			// Removing text between a lone CR and LF must leave two breaks.
			if (part.startsWith("\n") && next.endsWith("\r")) next += "\r";
			next += part;
		};
		changes.iterChanges((from, to, _fromB, _toB, inserted) => {
			append(source.slice(cursor, sourceOffset(from)));
			append(inserted.sliceString(0, inserted.length, this.lineBreak));
			cursor = sourceOffset(to);
		});
		append(source.slice(cursor));
		this.value = next;
		return this.value;
	}
}
