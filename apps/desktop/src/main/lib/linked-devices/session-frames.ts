import type { ServerHttp2Stream } from "node:http2";
import { closeStream, MAX_FRAME, writeFrame } from "./wire";

// A request advertises support independently on each stream. An old peer
// still speaks the original one-line protocol, without re-pairing the PCs.
export const SESSION_HEADER = "x-gatedspace-history";
export const SESSION_FORMAT = "parts-v1";

export function sessionResponse(path: string) {
	return (
		path === "codexSession.stream" ||
		path === "codexSession.earlier" ||
		path === "codexSession.linkedItem" ||
		path === "geminiSession.stream" ||
		path === "geminiSession.get" ||
		path === "claudeSession.stream" ||
		path === "claudeSession.history" ||
		path === "ollama.stream"
	);
}

// Keep the request, catalog, workspace and individual wire frame limits intact.
// Bound both the encoded reply and the result of applying a tiny text splice.
export const MAX_SESSION_BYTES = 128 * 1024 * 1024;
const PART_CHARS = 256 * 1024;
const MAX_PARTS = Math.ceil(MAX_SESSION_BYTES / (PART_CHARS - 1));

// JSON here never contains literal line breaks. HTTP/2 orders the parts.
// '>' continues a reply and '<' finishes it. Neither is a legacy frame prefix.
export function* splitReply(text: string) {
	if (text.length <= PART_CHARS) {
		yield text;
		return;
	}
	let at = 0;
	while (at < text.length) {
		let end = Math.min(text.length, at + PART_CHARS);
		const last = text.charCodeAt(end - 1);
		if (end < text.length && last >= 0xd800 && last <= 0xdbff) end--;
		yield (end < text.length ? ">" : "<") + text.slice(at, end);
		at = end;
	}
}

/** Per-stream state. A disconnect discards an incomplete reply, so a partial
 * transcript (especially one missing an approval) can never reach the pane. */
export function joinReplies(receive: (text: string) => void) {
	let parts: string[] = [];
	let bytes = 0;
	return (line: string) => {
		if (line[0] !== ">" && line[0] !== "<") {
			if (parts.length) throw new Error("Incomplete desktop response.");
			return receive(line);
		}
		const piece = line.slice(1);
		bytes += Buffer.byteLength(piece);
		if (
			!piece ||
			piece.length > PART_CHARS ||
			parts.length >= MAX_PARTS ||
			bytes > MAX_SESSION_BYTES ||
			(line[0] === ">" && piece.length < PART_CHARS - 1) ||
			(line[0] === "<" && !parts.length)
		)
			throw new Error("Invalid desktop response part.");
		parts.push(piece);
		if (line[0] === ">") return;
		const text = parts.join("");
		parts = [];
		bytes = 0;
		receive(text);
	};
}

/** Serialize writes and respect the HTTP/2 send window. While blocked, the
 * snapshot producer keeps just its newest state. Ordered events (e.g. Claude
 * events behind a replay) must queue in order or reconnect for a fresh replay. */
export class ReplyWriter {
	private active?: Generator<string>;
	private queue: string[] = [];
	private queuedBytes = 0;
	private ending = false;
	onIdle?: () => void;

	constructor(
		private readonly stream: ServerHttp2Stream,
		private readonly multipart: boolean,
	) {}

	get busy() {
		return !!this.active;
	}

	get closed() {
		return (
			this.ending ||
			this.stream.closed ||
			this.stream.destroyed ||
			this.stream.writableEnded
		);
	}

	write(text: string) {
		if (this.closed) return;
		const bytes = Buffer.byteLength(text);
		if (bytes > (this.multipart ? MAX_SESSION_BYTES : MAX_FRAME))
			throw new Error("The desktop response exceeds the transfer limit.");
		if (this.active) {
			this.queuedBytes += bytes;
			if (this.queuedBytes > MAX_FRAME || this.queue.length >= 4096) {
				closeStream(this.stream);
				return;
			}
			this.queue.push(text);
			return;
		}
		this.active = this.parts(text);
		this.pump();
	}

	end() {
		this.ending = true;
		if (!this.active && !this.stream.destroyed && !this.stream.closed)
			this.stream.end();
	}

	private *parts(text: string) {
		if (this.multipart) yield* splitReply(text);
		else yield text;
	}

	private pump = () => {
		while (this.active) {
			const part = this.active.next();
			if (part.done) {
				const next = this.queue.shift();
				if (next === undefined) {
					this.active = undefined;
					if (this.ending) this.end();
					else this.onIdle?.();
					return;
				}
				this.queuedBytes -= Buffer.byteLength(next);
				this.active = this.parts(next);
				continue;
			}
			if (!writeFrame(this.stream, part.value)) return;
			if (this.stream.writableNeedDrain) {
				this.stream.once("drain", this.pump);
				return;
			}
		}
	};
}
