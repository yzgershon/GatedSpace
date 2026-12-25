import type { ClientHttp2Session } from "node:http2";
import {
	type HostCatalog,
	hostCatalogSchema,
	type LinkedCall,
	supportsOllama,
	visibleHostCatalog,
} from "shared/linked-devices";
import type { Identity, Pin } from "./identity";
import type { LinkNetwork } from "./network";
import { callRemote, OFFLINE, observeRemote } from "./rpc";
import { dial, finishSession, readFrames, request } from "./wire";
import { openWorkspaceProxy } from "./workspace-proxy";

interface ClientOptions {
	network: () => Promise<LinkNetwork>;
	port: number;
	identity: Identity;
	desktop: Pin & { machineId: string };
	changed: () => void;
}

export type LinkedEvent =
	| { type: "data"; value: unknown }
	| { type: "error"; message: string };
interface Observation {
	op: LinkedCall;
	emit: (event: LinkedEvent) => void;
	cancel?: () => void;
}

export class LinkedClient {
	private stopped = false;
	private epoch = 0;
	private proxy?: Awaited<ReturnType<typeof openWorkspaceProxy>>;
	private session: ClientHttp2Session | null = null;
	private retry?: ReturnType<typeof setTimeout>;
	private failures = 0;
	private observations = new Set<Observation>();
	catalog: HostCatalog | null = null;
	error: string | null = null;
	constructor(private readonly options: ClientOptions) {}

	get online() {
		return !!this.session && !this.session.closed && !this.session.destroyed;
	}
	get address() {
		return this.proxy ? { url: this.proxy.url, token: this.proxy.token } : null;
	}

	async start() {
		const proxy = await openWorkspaceProxy(() =>
			this.online ? this.session : null,
		);
		if (this.stopped) return proxy.close();
		this.proxy = proxy;
		this.options.changed();
		void this.connect();
	}

	private async connect() {
		const epoch = ++this.epoch;
		const { network, port, desktop, identity } = this.options;
		try {
			const info = await network();
			if (this.stopped || epoch !== this.epoch) return;
			const peer = info.peers.find((node) => node.id === desktop.id);
			if (!peer) throw new Error("This desktop is missing from Tailscale.");
			if (!peer.online)
				throw new Error(`Wake ${desktop.name} and keep GatedSpace open.`);
			const session = await dial(
				info.self.ip,
				{ ip: peer.ip, port },
				identity,
				peer,
				desktop,
			);
			if (this.stopped || epoch !== this.epoch) return session.destroy();
			const timeout = setTimeout(() => session.destroy(), 15_000);
			session.once("close", () => {
				clearTimeout(timeout);
				if (this.stopped || epoch !== this.epoch) return;
				this.session = null;
				this.scheduleRetry();
			});
			const stream = request(session, "/catalog");
			stream.once("response", (headers) => {
				if (headers[":status"] === 403 && epoch === this.epoch)
					this.error =
						"Access was declined. Check the paired computers on " +
						desktop.name +
						".";
			});
			stream.once("close", () => finishSession(session));
			readFrames(
				stream,
				(text) => {
					const catalog = hostCatalogSchema.parse(JSON.parse(text));
					if (
						catalog.machineId !== desktop.machineId ||
						this.stopped ||
						epoch !== this.epoch
					) {
						finishSession(session);
						return;
					}
					clearTimeout(timeout);
					const first = this.session !== session;
					this.failures = 0;
					this.error = null;
					this.catalog = visibleHostCatalog(catalog);
					this.session = session;
					if (first) {
						for (const observation of this.observations)
							this.attach(observation, session);
					}
					this.options.changed();
				},
				4 * 1024 * 1024,
			);
			stream.end();
		} catch (error) {
			if (this.stopped || epoch !== this.epoch) return;
			this.error =
				error instanceof Error &&
				/identity changed|Tailscale|Wake /.test(error.message)
					? error.message
					: `Waiting for GatedSpace on ${desktop.name}.`;
			this.scheduleRetry();
		}
	}

	private scheduleRetry() {
		if (this.stopped || this.retry) return;
		const delay = Math.min(30_000, 1000 * 2 ** Math.min(5, this.failures++));
		this.retry = setTimeout(() => {
			this.retry = undefined;
			void this.connect();
		}, delay);
		this.options.changed();
	}

	retryNow() {
		if (this.stopped) return;
		const active = this.session;
		if (this.online && active) {
			// A sleeping laptop may still have a half-open TCP connection.
			// Probe it on wake without replaying any in-flight action.
			const timer = setTimeout(() => active.destroy(), 3000);
			try {
				if (
					!active.ping((error) => {
						clearTimeout(timer);
						if (error) finishSession(active);
					})
				)
					active.destroy();
			} catch {
				clearTimeout(timer);
				active.destroy();
			}
			return;
		}
		clearTimeout(this.retry);
		this.retry = undefined;
		void this.connect();
	}

	private checkProvider(op: LinkedCall) {
		if (supportsOllama(this.catalog)) return;
		if (
			op.path.startsWith("ollama.") ||
			(op.input &&
				typeof op.input === "object" &&
				"provider" in op.input &&
				op.input.provider === "ollama")
		)
			throw new Error("This provider is unavailable on this linked computer.");
	}

	async call(op: LinkedCall) {
		this.checkProvider(op);
		if (
			!this.online ||
			!this.session ||
			op.machineId !== this.options.desktop.machineId
		)
			throw new Error(OFFLINE);
		// Never queue or retry a mutation. Only observations are reattached.
		return callRemote(this.session, op);
	}

	observe(op: LinkedCall, emit: Observation["emit"]) {
		this.checkProvider(op);
		if (this.stopped || op.machineId !== this.options.desktop.machineId)
			throw new Error(OFFLINE);
		const observation: Observation = { op, emit };
		this.observations.add(observation);
		if (this.session) this.attach(observation, this.session);
		return () => {
			this.observations.delete(observation);
			observation.cancel?.();
		};
	}

	private attach(observation: Observation, session: ClientHttp2Session) {
		observation.cancel?.();
		const { op, emit } = observation;
		const cancel = observeRemote(
			session,
			op,
			(value) => {
				if (this.session !== session || !this.observations.has(observation))
					return;
				emit({ type: "data", value });
			},
			(error) => {
				if (
					this.stopped ||
					observation.cancel !== cancel ||
					!this.observations.has(observation)
				)
					return;
				if (error) {
					this.observations.delete(observation);
					emit({ type: "error", message: error });
				} else if (this.session === session) {
					// A silently truncated stream is unsafe. Reestablish all observers
					// from current state instead of leaving an idle-looking pane.
					finishSession(session);
				}
			},
		);
		observation.cancel = cancel;
	}

	stop() {
		this.stopped = true;
		this.epoch++;
		clearTimeout(this.retry);
		for (const obs of this.observations) obs.cancel?.();
		this.observations.clear();
		this.session?.destroy();
		this.session = null;
		this.proxy?.close();
		this.proxy = undefined;
	}
}
