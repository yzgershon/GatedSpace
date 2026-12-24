import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import {
	type Computer,
	LINK_PORT,
	type LinkedCall,
	type LinkedStatus,
	type NearbyComputer,
	PAIR_WINDOW_MS,
} from "shared/linked-devices";
import { LinkedClient, type LinkedEvent } from "./client";
import { type HostApi, LinkedHost } from "./host";
import { type LinkProfile, newIdentity, profileSchema } from "./identity";
import { type LinkNetwork, readNetwork } from "./network";
import { Pairing } from "./pairing";
import { OFFLINE } from "./rpc";
import { dial, finishSession, request } from "./wire";

function publicName(node: Computer): Computer {
	return { id: node.id, name: node.name };
}
interface Options {
	profile: LinkProfile;
	save: (value: LinkProfile) => void;
	api: HostApi;
	network?: () => Promise<LinkNetwork>;
	port?: number;
}

export class DeviceLinks {
	private readonly events = new EventEmitter();
	private readonly port: number;
	private readonly network: () => Promise<LinkNetwork>;
	private profile: LinkProfile;
	private self: Computer | null = null;
	private client?: LinkedClient;
	private host?: LinkedHost;
	private challenge?: Pairing;
	private acceptUntil: number | null = null;
	private deadline?: ReturnType<typeof setTimeout>;
	private hostRetry?: ReturnType<typeof setTimeout>;
	private hostError: string | null = null;
	private pairError: string | null = null;
	private connectingTo: Computer | null = null;
	private creating?: ReturnType<typeof newIdentity>;
	private disposed = false;

	constructor(private readonly options: Options) {
		this.port = options.port ?? LINK_PORT;
		this.network = async () => {
			const network = await (options.network ?? readNetwork)();
			this.self = publicName(network.self);
			return network;
		};
		this.profile = profileSchema.parse(options.profile);
	}

	private changed = () => {
		if (!this.disposed) this.events.emit("changed");
	};

	layoutChanged() {
		this.changed();
	}

	get continuationPeer() {
		const { client, desktop, clientPairId } = this.profile;
		return (
			desktop?.cacheId ??
			(client ? (clientPairId ?? client.fingerprint) : undefined)
		);
	}

	workspaceUnavailable() {
		// Drop open file and terminal streams too, not just future RPC calls.
		this.host?.disconnect();
	}

	subscribe(notify: () => void) {
		this.events.on("changed", notify);
		return () => {
			this.events.off("changed", notify);
		};
	}

	get status(): LinkedStatus {
		const { desktop, client, hosting } = this.profile;
		return {
			self: this.self,
			hosting,
			keepAwake: !!client && !!this.profile.keepAwake,
			listening: !!this.host?.listening,
			clientConnected: !!this.host?.connected,
			client: client ? publicName(client) : null,
			acceptUntil: this.acceptUntil,
			challenge: this.challenge?.visible ?? null,
			connectingTo: this.connectingTo,
			desktop: desktop
				? {
						...publicName(desktop),
						machineId: desktop.machineId,
						cacheId: desktop.cacheId,
					}
				: null,
			online: !!this.client?.online,
			proxy: this.client?.address ?? null,
			catalog: this.client?.catalog ?? null,
			incoming: this.options.api.incoming?.() ?? [],
			error: this.pairError ?? this.hostError ?? this.client?.error ?? null,
		};
	}

	private save(patch: Partial<LinkProfile>) {
		if (this.disposed) throw new Error("GatedSpace is closing.");
		const next = profileSchema.parse({ ...this.profile, ...patch });
		this.options.save(next);
		this.profile = next;
	}

	private async ensureIdentity() {
		if (this.profile.identity) return this.profile.identity;
		this.creating ??= newIdentity().finally(() => {
			this.creating = undefined;
		});
		const identity = await this.creating;
		if (!this.profile.identity) this.save({ identity });
		return identity;
	}

	async start() {
		if (this.profile.hosting && this.profile.client) void this.startHost();
		if (this.profile.desktop) await this.startClient();
	}

	async discover(): Promise<NearbyComputer[]> {
		const network = await this.network();
		this.changed();
		return network.peers.map((node) => ({
			...publicName(node),
			online: node.online,
		}));
	}

	private canPair = () =>
		!!this.acceptUntil &&
		Date.now() < this.acceptUntil &&
		!this.profile.client &&
		!this.profile.desktop &&
		!this.challenge &&
		!this.connectingTo;

	private async startHost() {
		if (this.host || this.disposed) return;
		clearTimeout(this.hostRetry);
		const host: LinkedHost = new LinkedHost({
			api: this.options.api,
			network: this.network,
			trustedClient: () => this.profile.client,
			canPair: this.canPair,
			pair: (stream, session, peer) => {
				if (!this.canPair() || !this.acceptUntil || this.host !== host)
					throw new Error("Pairing closed.");
				this.challenge = new Pairing(
					stream,
					session,
					peer,
					true,
					this.acceptUntil,
					this.options.api.machineId,
					this.changed,
					(result) => {
						this.challenge = undefined;
						if (result) {
							this.save({
								client: result.pin,
								clientPairId: randomUUID(),
								hosting: true,
							});
							this.endWindow();
						} else
							this.pairError =
								"Pairing canceled. Check both computers and try again.";
						this.changed();
					},
				);
				this.changed();
			},
			changed: this.changed,
			failed: () => this.hostFailed(host),
		});
		this.host = host;
		try {
			const network = await this.network();
			if (this.host !== host) return;
			await host.start(network, this.port, await this.ensureIdentity());
			if (this.host !== host) return;
			this.hostError = null;
			this.changed();
		} catch {
			this.hostFailed(host);
		}
	}

	private hostFailed(host: LinkedHost) {
		if (this.host !== host || this.disposed) return;
		this.host = undefined;
		host.stop();
		this.hostError =
			"Couldn’t listen on Tailscale. Check the connection and close any second copy hosting on this computer.";
		if (this.profile.hosting || this.canPair())
			this.hostRetry = setTimeout(() => {
				void this.startHost();
			}, 20_000);
		this.changed();
	}

	async allowPairing() {
		if (this.profile.client || this.profile.desktop)
			throw new Error("Remove the current computer link before pairing again.");
		if (this.connectingTo || this.challenge || this.acceptUntil)
			throw new Error("Finish the current pairing before starting another.");
		this.pairError = null;
		// Reserve the hosting role before key generation yields, so a second
		// renderer cannot simultaneously start a pairing in the other direction.
		const expires = Date.now() + PAIR_WINDOW_MS;
		this.acceptUntil = expires;
		this.deadline = setTimeout(() => this.cancelPairing(), PAIR_WINDOW_MS);
		this.changed();
		try {
			await this.ensureIdentity();
		} catch (error) {
			if (this.acceptUntil === expires) this.cancelPairing();
			throw error;
		}
		if (this.disposed || this.acceptUntil !== expires) return;
		await this.startHost();
		this.changed();
	}

	private endWindow() {
		clearTimeout(this.deadline);
		this.acceptUntil = null;
	}

	async pairTo(id: string) {
		if (this.profile.desktop || this.profile.client)
			throw new Error("Remove the current computer link before pairing again.");
		if (this.connectingTo || this.challenge || this.acceptUntil)
			throw new Error(
				"Finish the current pairing or disconnect the previous desktop first.",
			);
		this.pairError = null;
		const attempt = { id, name: "desktop" };
		this.connectingTo = attempt;
		this.changed();
		try {
			const network = await this.network();
			if (this.connectingTo !== attempt || this.disposed) return;
			const node = network.peers.find((peer) => peer.id === id);
			if (!node?.online) throw new Error("This computer is offline.");
			attempt.name = node.name;
			this.changed();
			const identity = await this.ensureIdentity();
			if (this.connectingTo !== attempt || this.disposed) return;
			const session = await dial(
				network.self.ip,
				{ ip: node.ip, port: this.port },
				identity,
				node,
			);
			if (this.connectingTo !== attempt || this.disposed)
				return session.destroy();
			const stream = request(session, "/pair");
			stream.once("close", () => finishSession(session));
			this.challenge = new Pairing(
				stream,
				session,
				node,
				false,
				Date.now() + PAIR_WINDOW_MS,
				this.options.api.machineId,
				this.changed,
				(result) => {
					this.challenge = undefined;
					this.connectingTo = null;
					if (result) {
						this.save({
							desktop: {
								...result.pin,
								machineId: result.machineId,
								cacheId: randomUUID(),
							},
						});
						void this.startClient();
					} else
						this.pairError =
							"Pairing ended. Choose Allow pairing on " +
							node.name +
							" and try again.";
					this.changed();
				},
			);
			this.changed();
		} catch {
			if (this.connectingTo !== attempt) return;
			this.connectingTo = null;
			this.pairError =
				"Open GatedSpace on " +
				attempt.name +
				" and choose Allow pairing. Check that both computers are connected to Tailscale.";
			this.changed();
		}
	}

	confirm(id: string) {
		if (!this.challenge) throw new Error("This pairing request has expired.");
		this.challenge.confirm(id);
	}

	cancelPairing() {
		this.challenge?.cancel();
		this.connectingTo = null;
		this.endWindow();
		this.pairError = null;
		if (!this.profile.hosting) this.stopHost();
		this.changed();
	}

	private async startClient() {
		const { desktop, identity } = this.profile;
		if (this.disposed || !desktop || !identity || this.client) return;
		const client = new LinkedClient({
			desktop,
			identity,
			network: this.network,
			port: this.port,
			changed: this.changed,
		});
		this.client = client;
		try {
			await client.start();
		} catch {
			if (this.client === client) {
				this.client = undefined;
				this.pairError =
					"Couldn’t open the local workspace connection. Try reconnecting.";
				this.changed();
			}
		}
	}

	reconnect() {
		this.pairError = null;
		if (this.profile.hosting && !this.host) void this.startHost();
		if (!this.client) void this.startClient();
		else this.client.retryNow();
		this.changed();
	}

	private stopHost() {
		clearTimeout(this.hostRetry);
		this.host?.stop();
		this.host = undefined;
		this.hostError = null;
	}

	setHosting(enabled: boolean) {
		if (enabled && !this.profile.client)
			throw new Error("Pair a laptop first.");
		this.save({ hosting: enabled });
		if (enabled) void this.startHost();
		else this.stopHost();
		this.changed();
	}

	setKeepAwake(enabled: boolean) {
		if (!this.profile.client) throw new Error("Pair a laptop first.");
		this.save({ keepAwake: enabled });
		this.changed();
	}

	revoke() {
		this.save({
			hosting: false,
			client: null,
			clientPairId: undefined,
			keepAwake: false,
		});
		this.stopHost();
		this.cancelPairing();
	}

	forget() {
		this.save({ desktop: null });
		this.client?.stop();
		this.client = undefined;
		this.changed();
	}

	call(op: LinkedCall) {
		if (!this.client) throw new Error(OFFLINE);
		return this.client.call(op);
	}
	observe(op: LinkedCall, notify: (event: LinkedEvent) => void) {
		if (!this.client) throw new Error(OFFLINE);
		return this.client.observe(op, notify);
	}

	dispose() {
		this.disposed = true;
		this.events.removeAllListeners();
		this.cancelPairing();
		this.client?.stop();
		this.stopHost();
	}
}
