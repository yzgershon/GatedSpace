import type { ClientHttp2Session, ServerHttp2Stream } from "node:http2";
import { type LinkedCall, linkedCallSchema } from "shared/linked-devices";
import {
	joinReplies,
	MAX_SESSION_BYTES,
	ReplyWriter,
	SESSION_FORMAT,
	SESSION_HEADER,
	sessionResponse,
} from "./session-frames";
import {
	closeStream,
	MAX_FRAME,
	readFrames,
	readRequest,
	request,
	respondError,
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

const legacySizeError =
	"This message is too large for the link. Open it on the desktop.";

function responseError(op: LinkedCall, error: string) {
	if (error === legacySizeError && sessionResponse(op.path))
		return "The desktop app cannot transfer this much session history. Update GatedSpace on the desktop, then reconnect.";
	return error;
}

function replyHeaders(op: LinkedCall) {
	return sessionResponse(op.path)
		? { [SESSION_HEADER]: SESSION_FORMAT }
		: undefined;
}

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
	supportsParts = false,
) {
	const raw = await readRequest(stream);
	if (stream.closed || stream.destroyed) return;
	const operation = linkedCallSchema.parse(JSON.parse(raw));
	if (operation.machineId !== machineId) return respondError(stream, 409);
	stream.respond({ ":status": 200 });
	const history = sessionResponse(operation.path);
	const multipart = history && supportsParts;
	const output = new ReplyWriter(stream, multipart);
	const limit = multipart ? MAX_SESSION_BYTES : MAX_FRAME;
	const tooLarge = !history
		? "The desktop response is too large for this link."
		: multipart
			? "This session exceeds the linked history limit. The full conversation is still on the desktop."
			: "Update GatedSpace on the laptop to load this large session, then reconnect.";
	const fail = (error: unknown) => {
		if (output.closed) return;
		output.write(
			(observe ? "!" : "") + JSON.stringify({ error: errorText(error) }),
		);
		output.end();
	};
	try {
		if (!observe) {
			const value = await api.call(operation);
			const response = JSON.stringify({ value });
			if (Buffer.byteLength(response) > limit) throw new Error(tooLarge);
			output.write(response);
			output.end();
			return;
		}
		const snapshot =
			operation.path !== "claudeSession.stream" &&
			operation.path !== "ollama.stream";
		let previous = "";
		let lastWrite = Number.NEGATIVE_INFINITY;
		let timer: ReturnType<typeof setTimeout> | undefined;
		let pending: unknown;
		let stop: (() => void) | undefined;
		const flush = () => {
			timer = undefined;
			if (output.closed) return;
			if (output.busy) {
				output.onIdle = flush;
				return;
			}
			output.onIdle = undefined;
			try {
				const current = JSON.stringify({ value: pending });
				pending = undefined;
				if (current === previous) return;
				if (Buffer.byteLength(current) >= limit)
					return fail(new Error(tooLarge));
				const frame = diffFrame(previous, current);
				output.write(Buffer.byteLength(frame) > limit ? `=${current}` : frame);
				previous = current;
				lastWrite = performance.now();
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
				if (output.closed) return;
				if (!snapshot) {
					try {
						const frame = `=${JSON.stringify({ value })}`;
						if (Buffer.byteLength(frame) > limit)
							return fail(new Error(tooLarge));
						output.write(frame);
					} catch (err) {
						fail(err);
					}
					return;
				}
				pending = value;
				if (timer || output.onIdle) return;
				// Send the first update after an idle period (usually the user's
				// prompt) immediately. Only coalesce a burst of streaming updates.
				const wait = 85 - (performance.now() - lastWrite);
				if (wait <= 0) flush();
				else timer = setTimeout(flush, wait);
			},
			fail,
		);
		if (stream.closed || stream.destroyed) stop();
	} catch (error) {
		fail(error);
	}
}

export function callRemote(
	session: ClientHttp2Session,
	op: LinkedCall,
): Promise<unknown> {
	return new Promise((resolve, reject) => {
		const body = encodeRequest(op);
		const stream = request(session, "/call", replyHeaders(op));
		const timeout = setTimeout(() => closeStream(stream), 120_000);
		stream.once("close", () => {
			clearTimeout(timeout);
			reject(new Error(UNCONFIRMED));
		});
		const receive = (text: string) => {
			const frame = JSON.parse(text);
			if (typeof frame.error === "string")
				reject(new Error(responseError(op, frame.error)));
			else resolve(frame.value);
		};
		readFrames(
			stream,
			sessionResponse(op.path) ? joinReplies(receive) : receive,
		);
		stream.end(body);
	});
}

export function observeRemote(
	session: ClientHttp2Session,
	op: LinkedCall,
	onData: (data: unknown) => void,
	disconnected: (error?: string) => void,
) {
	let body: string;
	try {
		body = encodeRequest(op);
	} catch (error) {
		// Report a bad observation after attach has registered its cancel
		// handle. It must not break catalog updates for all other sessions.
		queueMicrotask(() => disconnected(errorText(error)));
		return () => {};
	}
	const stream = request(session, "/observe", replyHeaders(op));
	const history = sessionResponse(op.path);
	let previous = "";
	let error: string | undefined;
	stream.once("close", () => disconnected(error));
	const receive = (text: string) => {
		if (text.startsWith("!")) {
			error = responseError(op, JSON.parse(text.slice(1)).error);
			return;
		}
		previous = applyFrame(previous, text);
		if (
			Buffer.byteLength(previous) >= (history ? MAX_SESSION_BYTES : MAX_FRAME)
		)
			throw new Error("Oversized snapshot update.");
		onData(JSON.parse(previous).value);
	};
	readFrames(stream, history ? joinReplies(receive) : receive);
	stream.end(body);
	return () => closeStream(stream);
}
