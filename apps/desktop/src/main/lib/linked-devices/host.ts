import type {
	Http2SecureServer,
	IncomingHttpHeaders,
	ServerHttp2Session,
	ServerHttp2Stream,
} from "node:http2";
import type { HostCatalog, SessionRef } from "shared/linked-devices";
import type { Identity, Pin } from "./identity";
import type { LinkNetwork, NetworkNode } from "./network";
import { type AgentApi, serveRpc } from "./rpc";
import { SESSION_FORMAT, SESSION_HEADER } from "./session-frames";
import {
	expectedPeer,
	finishSession,
	listen,
	peerIdentity,
	respondError,
	writeFrame,
} from "./wire";
import { serveWorkspace, type WorkspaceConnection } from "./workspace-proxy";

export interface HostApi {
	machineId: string;
	workspace: () => WorkspaceConnection | null;
	agents: AgentApi;
	catalog: () => HostCatalog;
	incoming?: () => SessionRef[];
	onCatalogChanged: (listener: () => void) => () => void;
}

export interface HostOptions {
	api: HostApi;
	network: () => Promise<LinkNetwork>;
	trustedClient: () => Pin | null;
	canPair: () => boolean;
	pair: (
		stream: ServerHttp2Stream,
		session: ServerHttp2Session,
		node: NetworkNode,
	) => void;
	changed: () => void;
	failed: () => void;
}

export class LinkedHost {
	private server?: Http2SecureServer;
	private sessions = new Set<ServerHttp2Session>();
	private active?: ServerHttp2Session;
	private stopped = false;
	constructor(private options: HostOptions) {}

	get connected() {
		return !!this.active && !this.active.destroyed;
	}
	get listening() {
		return !!this.server?.listening;
	}

	async start(network: LinkNetwork, port: number, identity: Identity) {
		const server = await listen(
			{ ip: network.self.ip, port },
			identity,
			(session) => {
				if (
					this.stopped ||
					(!this.options.trustedClient() && !this.options.canPair())
				) {
					finishSession(session);
					return;
				}
				this.sessions.add(session);
				const idle = setTimeout(() => {
					if (this.active !== session) session.destroy();
				}, 130_000);
				session.once("close", () => {
					clearTimeout(idle);
					this.sessions.delete(session);
					if (this.active === session) {
						this.active = undefined;
						this.options.changed();
					}
				});
			},
			(stream, route, headers) => this.handle(stream, route, headers),
		);
		if (this.stopped) {
			server.close();
			return;
		}
		this.server = server;
		server.on("error", () => {
			if (!this.stopped) this.options.failed();
		});
	}

	disconnect() {
		this.active = undefined;
		for (const session of this.sessions) session.destroy();
		this.sessions.clear();
	}

	stop() {
		this.stopped = true;
		this.disconnect();
		this.server?.close();
		this.server = undefined;
	}

	private async handle(
		stream: ServerHttp2Stream,
		route: string,
		headers: IncomingHttpHeaders,
	) {
		const session = stream.session as ServerHttp2Session | undefined;
		if (!session || this.stopped || !this.sessions.has(session))
			return respondError(stream, 403);
		if (route === "/pair" || route === "/catalog") {
			const { ip, fingerprint } = peerIdentity(session);
			const pin = this.options.trustedClient();
			const pairing = route === "/pair";
			if (pairing ? !this.options.canPair() : fingerprint !== pin?.fingerprint)
				return respondError(stream, 403);
			// Resolve the real Tailscale node from the TLS peer. Never trust
			// the device name or a claimed node ID in an incoming request.
			const network = await this.options.network();
			const node = network.peers.find((peer) => peer.ip === ip);
			if (!node || this.stopped || stream.closed || !this.sessions.has(session))
				return respondError(stream, 403);
			if (pairing) {
				if (!this.options.canPair()) return respondError(stream, 403);
				stream.respond({ ":status": 200 });
				this.options.pair(stream, session, node);
				return;
			}
			if (!pin || this.options.trustedClient()?.fingerprint !== pin.fingerprint)
				return respondError(stream, 403);
			expectedPeer(session, node, pin);
			if (this.active === session) return respondError(stream, 409);
			if (this.active) finishSession(this.active);
			this.active = session;
			this.watchCatalog(stream, session);
			this.options.changed();
			return;
		}
		// All application data requires the same authenticated session that
		// opened /catalog. No requests are accepted on the pairing socket.
		if (this.active !== session || !this.options.trustedClient())
			return respondError(stream, 403);
		const api = this.options.api;
		if (route === "/call" || route === "/observe")
			return serveRpc(
				stream,
				api.machineId,
				api.agents,
				route === "/observe",
				headers[SESSION_HEADER] === SESSION_FORMAT,
			);
		if (route.startsWith("/workspace/") || route.startsWith("/socket/")) {
			const local = api.workspace();
			if (!local || local.machineId !== api.machineId)
				return respondError(stream, 503);
			return serveWorkspace(stream, route, headers, local);
		}
		respondError(stream, 404);
	}

	private watchCatalog(stream: ServerHttp2Stream, session: ServerHttp2Session) {
		stream.respond({ ":status": 200 });
		let previous = "";
		const update = () => {
			if (stream.closed || this.active !== session) return;
			const next = JSON.stringify(this.options.api.catalog());
			if (next !== previous) writeFrame(stream, next);
			previous = next;
		};
		const detach = this.options.api.onCatalogChanged(update);
		stream.once("close", () => {
			detach();
			if (session === this.active) {
				this.active = undefined;
				this.sessions.delete(session);
				finishSession(session);
				this.options.changed();
			}
		});
		update();
	}
}
