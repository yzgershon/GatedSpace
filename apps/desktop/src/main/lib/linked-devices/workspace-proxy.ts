import { randomBytes } from "node:crypto";
import {
	createServer,
	request as httpRequest,
	type IncomingMessage,
	type ServerResponse,
} from "node:http";
import type {
	ClientHttp2Session,
	IncomingHttpHeaders,
	ServerHttp2Stream,
} from "node:http2";
import type { Duplex } from "node:stream";
import { closeStream, request, respondError } from "./wire";

export interface WorkspaceConnection {
	port: number;
	secret: string;
	machineId: string;
}

// The desktop's host-service secret stays in its main process. Only these
// host-service families are part of the linked workspace protocol. In
// particular never proxy auth, cloud, hooks or terminal daemon management.
const allowedProcedure =
	/^(?:(?:git|filesystem)\.[a-zA-Z]+|workspace\.(?:list|get|gitStatus|update)|project\.(?:get|list|findByPath|rename)|terminal\.(?:listSessions|createSession|countBackgroundSessions|launchSession|writeInput|killSession)|config\.(?:getWorkspaceRunDefinition|getConfigContent|shouldShowSetupCard)|terminalAgents\.(?:list|listByWorkspace|findActive|getOrCreate)|host\.info|ports\.getAll|settings\.(?:branchPrefix|worktreeLocation)\.get|settings\.agentConfigs\.list|health\.check)$/;
export function allowedPath(path: string, socket: boolean) {
	// Only printable URL bytes, with no fragment or backslash. Unicode is percent encoded.
	if (path.length > 24_000 || /[^!-~]|[#\\]/.test(path)) return false;
	const [pathname] = path.split("?");
	if (socket)
		return /^\/(events|terminal\/[a-zA-Z0-9_-]{1,160})$/.test(pathname);
	if (!pathname.startsWith("/trpc/")) return false;
	const procs = pathname.slice(6).split(",");
	return procs.length <= 100 && procs.every((p) => allowedProcedure.test(p));
}

function pipeSocket(a: Duplex, b: Duplex) {
	const close = () => {
		a.destroy();
		b.destroy();
	};
	a.once("error", close);
	b.once("error", close);
	a.once("close", close);
	b.once("close", close);
	a.pipe(b);
	b.pipe(a);
}

/** Run on the host. No incoming host, port, cookies, origin, redirects or PSK
 * are forwarded. The authority is always the local service we own. */
export function serveWorkspace(
	stream: ServerHttp2Stream,
	route: string,
	headers: IncomingHttpHeaders,
	local: WorkspaceConnection,
) {
	const socket = route.startsWith("/socket/");
	const path = route.slice(socket ? "/socket".length : "/workspace".length);
	const method = headers["x-link-method"];
	const key = headers["sec-websocket-key"];
	if (
		!allowedPath(path, socket) ||
		(method !== "POST" && method !== "GET") ||
		(socket &&
			(method !== "GET" ||
				typeof key !== "string" ||
				!/^[a-zA-Z0-9+/]{22}==$/.test(key)))
	) {
		respondError(stream, 403);
		return;
	}
	const accept = headers["trpc-accept"];
	const clientId = headers["x-superset-client-machine-id"];
	const upstream = httpRequest({
		host: "127.0.0.1",
		port: local.port,
		method,
		path,
		headers: {
			authorization: `Bearer ${local.secret}`,
			...(typeof clientId === "string"
				? { "x-superset-client-machine-id": clientId }
				: {}),
			...(socket && typeof key === "string"
				? {
						connection: "Upgrade",
						upgrade: "websocket",
						"sec-websocket-key": key,
						"sec-websocket-version": "13",
					}
				: {
						"content-type": "application/json",
						...(typeof accept === "string" ? { "trpc-accept": accept } : {}),
					}),
		},
	});
	stream.once("close", () => upstream.destroy());
	upstream.once("error", () => respondError(stream, 502));
	upstream.once("response", (res) => {
		if (stream.closed || socket) {
			res.destroy();
			respondError(stream, 502);
			return;
		}
		stream.respond({
			":status": res.statusCode ?? 502,
			"content-type": res.headers["content-type"] || "application/json",
		});
		res.on("error", () => closeStream(stream));
		stream.once("close", () => res.destroy());
		res.pipe(stream);
	});
	if (socket) {
		upstream.once("upgrade", (response, conn, head) => {
			const value = response.headers["sec-websocket-accept"];
			if (stream.closed || typeof value !== "string") {
				conn.destroy();
				respondError(stream, 502);
				return;
			}
			stream.respond({ ":status": 200, "sec-websocket-accept": value });
			if (head.length) stream.write(head);
			pipeSocket(conn, stream);
		});
		upstream.end();
	} else if (method === "GET") upstream.end();
	else stream.pipe(upstream);
}

function cors(req: IncomingMessage, res: ServerResponse) {
	const origin = req.headers.origin;
	if (
		!origin ||
		origin === "null" ||
		/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin)
	)
		res.setHeader("access-control-allow-origin", origin || "null");
	res.setHeader("access-control-allow-methods", "GET, POST, OPTIONS");
	res.setHeader(
		"access-control-allow-headers",
		"Content-Type, Authorization, trpc-accept, x-superset-client-machine-id",
	);
	res.setHeader("cache-control", "no-store");
}

// The renderer uses its normal host-service client, including tRPC batching,
// the filesystem event socket and terminal reattachment. A random, per-launch
// loopback token authenticates the renderer even when the desktop is asleep.
export async function openWorkspaceProxy(
	getConnection: () => ClientHttp2Session | null,
) {
	const token = randomBytes(32).toString("base64url");
	const server = createServer({ maxHeaderSize: 32 * 1024 }, (req, res) => {
		cors(req, res);
		const fail = (status: number) => {
			if (res.headersSent) res.destroy();
			else
				res.writeHead(status, { "content-type": "application/json" }).end("{}");
		};
		const path = req.url ?? "";
		if (!allowedPath(path, false)) return fail(403);
		if (req.method === "OPTIONS") {
			res.writeHead(204).end();
			return;
		}
		if (
			req.headers.authorization !== `Bearer ${token}` ||
			(req.method !== "GET" && req.method !== "POST")
		)
			return fail(403);
		const session = getConnection();
		if (!session) return fail(503);
		try {
			const headers: Record<string, string> = { "x-link-method": req.method };
			for (const name of ["trpc-accept", "x-superset-client-machine-id"]) {
				const value = req.headers[name];
				if (typeof value === "string") headers[name] = value;
			}
			const stream = request(session, `/workspace${path}`, headers);
			res.on("close", () => closeStream(stream));
			req.once("error", () => closeStream(stream));
			stream.once("close", () => {
				if (!res.writableEnded) fail(502);
			});
			stream.once("response", (response) => {
				const type = response["content-type"];
				res.writeHead(Number(response[":status"] ?? 502), {
					"content-type": typeof type === "string" ? type : "application/json",
				});
				stream.pipe(res);
			});
			req.pipe(stream);
		} catch {
			fail(503);
		}
	});
	const sockets = new Set<Duplex>();
	server.on("connection", (socket) => {
		sockets.add(socket);
		socket.once("close", () => sockets.delete(socket));
	});
	server.on("upgrade", (req, conn, head) => {
		conn.once("error", () => conn.destroy());
		try {
			const session = getConnection();
			const target = new URL(req.url ?? "", "http://127.0.0.1");
			const key = req.headers["sec-websocket-key"];
			if (
				!session ||
				!key ||
				!allowedPath(req.url ?? "", true) ||
				target.searchParams.get("token") !== token ||
				req.headers.upgrade?.toLowerCase() !== "websocket"
			)
				return conn.destroy();
			target.searchParams.delete("token");
			const stream = request(
				session,
				`/socket${target.pathname}${target.search}`,
				{
					"x-link-method": "GET",
					"sec-websocket-key": key,
				},
			);
			conn.once("close", () => closeStream(stream));
			stream.once("close", () => conn.destroy());
			stream.once("response", (response) => {
				const value = response["sec-websocket-accept"];
				if (
					response[":status"] !== 200 ||
					typeof value !== "string" ||
					!/^[a-zA-Z0-9+/]{27}=$/.test(value)
				)
					return conn.destroy();
				conn.write(
					"HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Accept: " +
						value +
						"\r\n\r\n",
				);
				if (head.length) stream.write(head);
				pipeSocket(conn, stream);
			});
		} catch {
			conn.destroy();
		}
	});
	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => {
			server.removeListener("error", reject);
			resolve();
		});
	});
	const address = server.address();
	if (!address || typeof address === "string")
		throw new Error("Cannot open workspace connection.");
	return {
		url: `http://127.0.0.1:${address.port}`,
		token,
		close() {
			server.close();
			for (const socket of sockets) socket.destroy();
		},
	};
}
