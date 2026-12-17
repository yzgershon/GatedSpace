import {
	type ClientHttp2Session,
	type ClientHttp2Stream,
	connect,
	constants,
	createSecureServer,
	type Http2SecureServer,
	type IncomingHttpHeaders,
	type ServerHttp2Session,
	type ServerHttp2Stream,
} from "node:http2";
import { isIPv4 } from "node:net";
import type { TLSSocket } from "node:tls";
import { LINK_PROTOCOL } from "shared/linked-devices";
import type { Identity, Pin } from "./identity";
import type { NetworkNode } from "./network";

const CONNECT_TIMEOUT = 10_000;
export const MAX_FRAME = 32 * 1024 * 1024;
const settings = { maxConcurrentStreams: 128, enablePush: false };
export type LinkStream = ServerHttp2Stream | ClientHttp2Stream;
export type LinkSession = ClientHttp2Session | ServerHttp2Session;
export type Endpoint = { ip: string; port: number };

function tls(session: LinkSession): TLSSocket {
	return session.socket as TLSSocket;
}

export function peerIdentity(session: LinkSession) {
	const socket = tls(session);
	const cert = socket.getPeerCertificate();
	const ip = socket.remoteAddress;
	if (
		!ip ||
		!isIPv4(ip) ||
		!cert?.fingerprint256 ||
		Date.parse(cert.valid_from) > Date.now() ||
		Date.parse(cert.valid_to) <= Date.now()
	)
		throw new Error("This computer did not present a valid identity.");
	return { ip, fingerprint: cert.fingerprint256, socket };
}

export function expectedPeer(
	session: LinkSession,
	node: NetworkNode,
	pin: Pin,
) {
	const peer = peerIdentity(session);
	if (
		peer.ip !== node.ip ||
		node.id !== pin.id ||
		peer.fingerprint !== pin.fingerprint
	)
		throw new Error(
			"This computer’s identity changed. Disconnect and pair it again.",
		);
}

/** A stream's close event can run inside Electron's native HTTP/2 teardown.
 * Re-entering session.destroy() there can bring down the main process on
 * Windows. Stop admission synchronously and let the native callback unwind. */
export function finishSession(session: LinkSession) {
	setImmediate(() => {
		if (!session.destroyed) session.destroy();
	});
}

function watchSession(session: LinkSession) {
	session.on("error", () => finishSession(session));
	session.once("goaway", () => finishSession(session));
	// An idle network switch must eventually close both halves of subscriptions.
	let busy = false;
	const heartbeat = setInterval(() => {
		if (busy || session.destroyed || session.closed) {
			session.destroy();
			clearInterval(heartbeat);
			return;
		}
		busy = true;
		try {
			if (
				!session.ping((error) => {
					busy = false;
					if (error) finishSession(session);
				})
			)
				session.destroy();
		} catch {
			session.destroy();
		}
	}, 15_000);
	heartbeat.unref();
	session.once("close", () => clearInterval(heartbeat));
}

export async function listen(
	endpoint: Endpoint,
	identity: Identity,
	onSession: (session: ServerHttp2Session) => void,
	onStream: (
		stream: ServerHttp2Stream,
		route: string,
		headers: IncomingHttpHeaders,
	) => Promise<void>,
): Promise<Http2SecureServer> {
	// Private, self-signed identities. The sole exception to the pin check in the
	// route handler is the explicit, time-limited pairing handshake.
	const server = createSecureServer({
		...identity,
		requestCert: true,
		rejectUnauthorized: false,
		minVersion: "TLSv1.3",
		allowHTTP1: false,
		settings,
		handshakeTimeout: CONNECT_TIMEOUT,
	});
	server.maxConnections = 12;
	server.on("session", (session) => {
		watchSession(session);
		try {
			peerIdentity(session);
			onSession(session);
		} catch {
			finishSession(session);
		}
	});
	server.on("stream", (stream, headers) => {
		stream.on("error", () => stream.close());
		if (
			headers[":method"] !== "POST" ||
			headers["x-gatedspace-link"] !== String(LINK_PROTOCOL)
		) {
			respondError(stream, 400);
			return;
		}
		void onStream(stream, headers[":path"] ?? "", headers).catch(() =>
			respondError(stream, 403),
		);
	});
	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(endpoint.port, endpoint.ip, () => {
			server.removeListener("error", reject);
			resolve();
		});
	});
	return server;
}

export function dial(
	localIp: string,
	endpoint: Endpoint,
	identity: Identity,
	node: NetworkNode,
	pin?: Pin,
): Promise<ClientHttp2Session> {
	return new Promise((resolve, reject) => {
		const session = connect(`https://${endpoint.ip}:${endpoint.port}`, {
			...identity,
			...{ localAddress: localIp },
			minVersion: "TLSv1.3",
			rejectUnauthorized: false,
			settings,
		});
		const fail = (err: Error) => {
			clearTimeout(timeout);
			finishSession(session);
			reject(err);
		};
		const closed = () => fail(new Error("The desktop disconnected."));
		const timeout = setTimeout(
			() => fail(new Error("The desktop did not answer.")),
			CONNECT_TIMEOUT,
		);
		session.once("error", fail);
		session.once("close", closed);
		session.once("connect", () => {
			try {
				if (pin) expectedPeer(session, node, pin);
				else if (peerIdentity(session).ip !== node.ip)
					throw new Error("The pairing address changed.");
				clearTimeout(timeout);
				session.off("error", fail);
				session.off("close", closed);
				watchSession(session);
				resolve(session);
			} catch (error) {
				fail(error as Error);
			}
		});
	});
}

export function request(
	session: ClientHttp2Session,
	path: string,
	headers: Record<string, string> = {},
) {
	const stream = session.request(
		{
			...headers,
			":method": "POST",
			":path": path,
			"x-gatedspace-link": String(LINK_PROTOCOL),
		},
		{ endStream: false },
	);
	stream.on("error", () => stream.close());
	return stream;
}

export function respondError(stream: ServerHttp2Stream, status: number) {
	if (stream.destroyed || stream.closed) return;
	if (stream.headersSent) {
		stream.close(constants.NGHTTP2_CANCEL);
		return;
	}
	stream.respond({ ":status": status });
	stream.end();
}

export function closeStream(stream: LinkStream) {
	if (!stream.closed && !stream.destroyed)
		stream.close(constants.NGHTTP2_CANCEL);
}

/** Newline-delimited JSON. Decode after framing so multibyte text survives any split. */
export function readFrames(
	stream: LinkStream,
	onFrame: (text: string) => void,
	limit = MAX_FRAME,
) {
	let pieces: Buffer[] = [];
	let size = 0;
	stream.on("data", (chunk: Buffer) => {
		try {
			let start = 0;
			while (start < chunk.length) {
				const newline = chunk.indexOf(10, start);
				const piece = chunk.subarray(
					start,
					newline < 0 ? chunk.length : newline,
				);
				size += piece.length;
				if (size > limit) throw new Error("Oversized message.");
				pieces.push(piece);
				if (newline < 0) return;
				const text = Buffer.concat(pieces, size).toString("utf8");
				size = 0;
				pieces = [];
				onFrame(text);
				start = newline + 1;
			}
		} catch {
			closeStream(stream);
		}
	});
}

export function writeFrame(stream: LinkStream, text: string) {
	// A slow laptop must not retain an unbounded transcript on the desktop.
	// A reconnect requests the current state again.
	if (stream.closed || stream.destroyed || !stream.writable) return false;
	if (
		stream.writableLength > MAX_FRAME ||
		Buffer.byteLength(text) > MAX_FRAME
	) {
		closeStream(stream);
		return false;
	}
	stream.write(`${text}\n`);
	return true;
}

export async function readRequest(
	stream: ServerHttp2Stream,
	limit = MAX_FRAME,
) {
	const chunks: Buffer[] = [];
	let size = 0;
	for await (const chunk of stream) {
		size += chunk.length;
		if (size > limit) throw new Error("Request too large.");
		chunks.push(chunk);
	}
	return Buffer.concat(chunks, size).toString("utf8");
}
