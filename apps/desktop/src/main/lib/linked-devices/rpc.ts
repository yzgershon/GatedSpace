import type { ClientHttp2Session, ServerHttp2Stream } from "node:http2";
import { type LinkedCall, linkedCallSchema } from "shared/linked-devices";
import {
	closeStream,
	MAX_FRAME,
	readFrames,
	readRequest,
	request,
	respondError,
	writeFrame,
} from "./wire";

export interface AgentApi {
	call(operation: LinkedCall): Promise<unknown>;
	subscribe(
		operation: LinkedCall,
		listener: (data: unknown) => void,
		onError: (error: unknown) => void,
	): Promise<() => void>;
}

export const OFFLINE =
	"Waiting for the desktop. Nothing will run on this computer.";
export const UNCONFIRMED =
	"The desktop disconnected before confirming. Check the conversation before sending again.";

// Codex and Gemini emit the whole timeline on every update. Send an initial
// snapshot, then at most 12 text splices per second over this ordered stream.
// A new connection always starts with a full snapshot.
export function diffFrame(previous: string, current: string) {
	if (!previous) return `=${current}`;
	let start = 0;
	const length = Math.min(previous.length, current.length);
	while (
		start < length &&
		previous.charCodeAt(start) === current.charCodeAt(start)
	)
		start++;
	let end = 0;
	while (
		end < length - start &&
		previous.charCodeAt(previous.length - end - 1) ===
			current.charCodeAt(current.length - end - 1)
	)
		end++;
	if (start + end < 64) return `=${current}`;
	return (
		"+" +
		JSON.stringify([start, end, current.slice(start, current.length - end)])
	);
}

export function applyFrame(previous: string, frame: string) {
	if (frame.startsWith("=")) return frame.slice(1);
	if (frame[0] !== "+" || !previous)
		throw new Error("Missing initial snapshot.");
	const [start, tail, replacement] = JSON.parse(frame.slice(1));
	if (
		!Number.isSafeInteger(start) ||
		!Number.isSafeInteger(tail) ||
		start < 0 ||
		tail < 0 ||
		start + tail > previous.length ||
		typeof replacement !== "string"
	)
		throw new Error("Invalid snapshot update.");
	return (
		previous.slice(0, start) +
		replacement +
		previous.slice(previous.length - tail)
	);
}

function errorText(error: unknown) {
	return error instanceof Error
		? error.message.slice(0, 1024)
		: "The desktop could not handle this request.";
}

const tooLarge =
	"This message is too large for the link. Open it on the desktop.";
function encodeRequest(op: LinkedCall) {
	const body = JSON.stringify(op);
	if (Buffer.byteLength(body) > MAX_FRAME)
		throw new Error("Attachments are too large. Try fewer files.");
	return body;
}

export async function serveRpc(
	stream: ServerHttp2Stream,
	machineId: string,
	api: AgentApi,
	observe: boolean,
) {
	const raw = await readRequest(stream);
	if (stream.closed || stream.destroyed) return;
	const operation = linkedCallSchema.parse(JSON.parse(raw));
	if (operation.machineId !== machineId) return respondError(stream, 409);
	stream.respond({ ":status": 200 });
	try {
		if (!observe) {
			const value = await api.call(operation);
			const response = JSON.stringify({ value });
			if (Buffer.byteLength(response) > MAX_FRAME) throw new Error(tooLarge);
			writeFrame(stream, response);
			stream.end();
			return;
		}
		const snapshot =
			operation.path !== "claudeSession.stream" &&
			operation.path !== "ollama.stream";
		let previous = "";
		let timer: ReturnType<typeof setTimeout> | undefined;
		let pending: unknown;
		let stop: (() => void) | undefined;
		const fail = (error: unknown) => {
			if (stream.closed || stream.destroyed || stream.writableEnded) return;
			if (timer) clearTimeout(timer);
			writeFrame(stream, `!${JSON.stringify({ error: errorText(error) })}`);
			stream.end();
		};
		const flush = () => {
			timer = undefined;
			if (stream.closed || stream.destroyed || stream.writableEnded) return;
			try {
				const current = JSON.stringify({ value: pending });
				pending = undefined;
				if (current === previous) return;
				if (Buffer.byteLength(current) >= MAX_FRAME)
					return fail(new Error(tooLarge));
				const frame = diffFrame(previous, current);
				writeFrame(
					stream,
					Buffer.byteLength(frame) > MAX_FRAME ? `=${current}` : frame,
				);
				previous = current;
			} catch (err) {
				fail(err);
			}
		};
		stream.once("close", () => {
			if (timer) clearTimeout(timer);
			stop?.();
		});
		stop = await api.subscribe(
			operation,
			(value) => {
				if (stream.closed || stream.destroyed || stream.writableEnded) return;
				if (!snapshot) {
					try {
						const frame = `=${JSON.stringify({ value })}`;
						if (Buffer.byteLength(frame) > MAX_FRAME)
							return fail(new Error(tooLarge));
						writeFrame(stream, frame);
					} catch (err) {
						fail(err);
					}
					return;
				}
				pending = value;
				if (!previous) flush();
				else if (!timer) timer = setTimeout(flush, 85);
			},
			fail,
		);
		if (stream.closed || stream.destroyed) stop();
	} catch (error) {
		writeFrame(
			stream,
			(observe ? "!" : "") + JSON.stringify({ error: errorText(error) }),
		);
		stream.end();
	}
}

export function callRemote(
	session: ClientHttp2Session,
	op: LinkedCall,
): Promise<unknown> {
	return new Promise((resolve, reject) => {
		const body = encodeRequest(op);
		const stream = request(session, "/call");
		const timeout = setTimeout(() => closeStream(stream), 120_000);
		stream.once("close", () => {
			clearTimeout(timeout);
			reject(new Error(UNCONFIRMED));
		});
		readFrames(stream, (text) => {
			const frame = JSON.parse(text);
			if (typeof frame.error === "string") reject(new Error(frame.error));
			else resolve(frame.value);
		});
		stream.end(body);
	});
}

export function observeRemote(
	session: ClientHttp2Session,
	op: LinkedCall,
	onData: (data: unknown) => void,
	disconnected: (error?: string) => void,
) {
	const stream = request(session, "/observe");
	let previous = "";
	let error: string | undefined;
	stream.once("close", () => disconnected(error));
	readFrames(stream, (text) => {
		if (text.startsWith("!")) {
			error = JSON.parse(text.slice(1)).error;
			return;
		}
		previous = applyFrame(previous, text);
		onData(JSON.parse(previous).value);
	});
	stream.end(JSON.stringify(op));
	return () => closeStream(stream);
}
