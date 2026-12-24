import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join, relative } from "node:path";
import {
	type ContinuationState,
	type DeviceFeatures,
	emptyFolderStatus,
	type FolderCommand,
	type FolderStatus,
	type HandoffProgress,
	type InspectRequest,
	type MoveRequest,
	type WorkspaceChoice,
} from "shared/linked-continuation";
import {
	type LinkedCall,
	linkedPane,
	type PublishedLayout,
	type SessionRef,
} from "shared/linked-devices";
import { z } from "zod";
import type { SyncVault } from "../../continuity/vault";
import type { DeviceLinks } from "../service";
import { bindingSchema, bindRoot } from "./files";
import {
	continueSession,
	type HandoffCall,
	HandoffDesk,
	journal,
	type NativeBridge,
	recoverHandoff,
	summarize,
} from "./handoff";
import { FolderReplica, folderEnvelope } from "./replica";
import { FolderSync, newConfig, type SyncConfig, syncConfig } from "./sync";

const grant = z.object({ binding: bindingSchema, id: z.uuid() });
const saved = z.object({
	pair: z.string().max(160),
	share: grant.optional(),
	sync: syncConfig.optional(),
	journal,
});
type Snapshot = z.infer<typeof saved>;
const documentName = "continuation-v1.vault";
export const internalRoutes = new Set([
	"folderSync.exchange",
	"handoff.exchange",
]);
interface Endpoints {
	links: Pick<
		DeviceLinks,
		"call" | "layoutChanged" | "status" | "subscribe" | "continuationPeer"
	>;
	vault: Pick<SyncVault, "directory" | "readDocument" | "writeDocument">;
	workspaces: () => WorkspaceChoice[];
	sessions: () => Map<string, SessionRef>;
	native: NativeBridge;
	notify: () => void;
}
function offline(): never {
	throw new Error(
		"Connect both computers with the updated version of GatedSpace.",
	);
}
function problem(error: unknown) {
	return error instanceof Error
		? error.message.slice(0, 220)
		: "Check the computer connection.";
}

export class LinkedContinuation {
	private state?: Snapshot;
	private desk?: HandoffDesk;
	private remote?: FolderReplica;
	private worker?: FolderSync;
	private workspaces: WorkspaceChoice[] = [];
	private revision = 0;
	private hostRequest?: DeviceFeatures["request"];
	private folder: FolderStatus = emptyFolderStatus;
	private handoff?: HandoffProgress;
	private active = false;
	private moving = false;
	private recovering = false;
	private error?: string;
	private closed = false;
	private lastConnection = "";
	private revisionTimer?: ReturnType<typeof setTimeout>;
	private scheduled?: ReturnType<typeof setTimeout>;
	private periodic?: ReturnType<typeof setInterval>;
	private off: () => void;
	private storage: string;
	constructor(private env: Endpoints) {
		this.storage = join(env.vault.directory, "folder-sync");
		this.off = env.links.subscribe(this.changed);
		this.changed();
	}
	get features(): DeviceFeatures | undefined {
		if (!this.state || !this.env.links.status.client) return undefined;
		const share = this.state.share;
		return {
			version: 1,
			available: this.active,
			workspaces: this.workspaces.map((w) => ({
				id: w.id,
				name: w.name.slice(0, 256),
				project: w.project.slice(0, 256),
			})),
			workspace:
				share && this.valid(share.binding)
					? { id: share.binding.id, grant: share.id, revision: this.revision }
					: undefined,
			request:
				this.hostRequest && this.hostRequest.until > Date.now()
					? this.hostRequest
					: undefined,
		};
	}
	get status(): ContinuationState {
		return {
			folders: this.folder,
			workspaces: this.workspaces,
			host: this.features,
			handoff: this.handoff,
			moved: this.desk?.records.map(summarize) ?? [],
			pending: this.desk?.pending?.source.key,
			error: this.error,
		};
	}
	private emit = (broadcast = false) => {
		if (this.closed) return;
		if (broadcast) this.env.notify();
		this.env.links.layoutChanged();
	};
	// The host publishes forward slashes even on Windows. bindRoot returns
	// the native spelling and separately pins the physical directory identity.
	private valid(binding: { id: string; cwd: string }) {
		return (
			this.active &&
			this.workspaces.some(
				(w) => w.id === binding.id && !relative(w.cwd, binding.cwd),
			)
		);
	}
	private require(pair: string) {
		if (
			this.closed ||
			!this.active ||
			!this.state ||
			this.state.pair !== pair ||
			this.env.links.continuationPeer !== pair
		)
			offline();
		const link = this.env.links.status;
		if (
			link.client
				? !link.hosting || !link.clientConnected
				: !link.online ||
					!link.desktop ||
					!link.catalog?.continuation?.available
		)
			offline();
	}
	private persist(patch: Partial<Snapshot>) {
		if (
			!this.state ||
			this.closed ||
			this.state.pair !== this.env.links.continuationPeer
		)
			offline();
		const next = saved.parse({ ...this.state, ...patch });
		this.env.vault.writeDocument(documentName, next);
		this.state = next;
	}
	private stopFolder() {
		clearTimeout(this.scheduled);
		this.worker?.close();
		this.worker = undefined;
	}
	private detach() {
		clearTimeout(this.revisionTimer);
		clearInterval(this.periodic);
		this.stopFolder();
		void this.remote?.close();
		this.remote = undefined;
		this.desk?.close();
		this.desk = undefined;
		this.state = undefined;
		this.lastConnection = "";
		this.handoff = undefined;
		this.hostRequest = undefined;
		this.folder = emptyFolderStatus;
	}
	dispose() {
		this.closed = true;
		this.off();
		this.detach();
	}
	private connect(pair: string) {
		const vault = this.env.vault;
		const initial: Snapshot = { pair, journal: { received: [], sent: [] } };
		const prior = existsSync(join(vault.directory, documentName))
			? vault.readDocument(documentName, saved, initial)
			: initial;
		this.state = prior.pair === pair ? prior : initial;
		this.error = undefined;
		this.desk = new HandoffDesk(
			this.env.links.status.client ? "desktop" : "laptop",
			this.env.native,
			this.state.journal,
			(log) => {
				this.persist({ journal: log });
				queueMicrotask(() => this.emit());
			},
			() => this.require(pair),
		);
		const config = this.state.sync;
		if (config)
			this.folder = {
				state: config.enabled ? "waiting" : "paused",
				enabled: config.enabled,
				localId: config.local.id,
				desktopId: config.desktopId,
				done: 0,
				total: 0,
			};
		// The tree periodically refreshes metadata itself. Reserve a full rehash
		// for an explicit refresh, particularly on battery.
		this.periodic = setInterval(() => this.schedule(250), 300000);
	}
	private changed = () => {
		if (this.closed) return;
		const { links } = this.env;
		const pair = links.continuationPeer;
		if (this.state?.pair !== pair) {
			this.detach();
			if (pair)
				try {
					this.connect(pair);
				} catch (error) {
					this.error = problem(error);
					return;
				}
		}
		if (!this.state || !this.active) return;
		const status = links.status;
		if (!status.desktop) return;
		const pc = status.online ? status.catalog?.continuation : undefined;
		const next = pc?.available
			? [pair, pc.workspace?.grant, pc.workspace?.revision].join(":")
			: "";
		if (next === this.lastConnection) return;
		const reconnect = !this.lastConnection;
		this.lastConnection = next;
		if (!next) {
			if (this.state.sync?.enabled)
				this.folder = {
					...this.folder,
					state: "waiting",
					message: "Waiting for the linked computer.",
				};
			return;
		}
		if (reconnect) void this.recover();
		this.schedule(1200);
	};
	publish(layout: PublishedLayout) {
		const wasActive = this.active;
		this.active = !!layout.organizationId;
		if (!this.active) {
			this.lastConnection = "";
			this.stopFolder();
			void this.remote?.close();
			this.remote = undefined;
		}
		const next = this.active && this.state ? this.env.workspaces() : [];
		const updated = JSON.stringify(next) !== JSON.stringify(this.workspaces);
		this.workspaces = next;
		if (updated || wasActive !== this.active) {
			this.lastConnection = "";
			this.changed();
			this.emit(true);
		}
		const adoption = this.desk?.adopting;
		if (
			adoption &&
			this.workspaces.some((w) => w.id === adoption.workspaceId)
		) {
			if (
				layout.sessions.some(
					(s) => s.key === adoption.key && s.sessionId === adoption.sessionId,
				)
			)
				this.desk?.adopted(adoption.key);
			else if (
				!this.env.links.status.incoming.some((s) => s.key === adoption.key)
			)
				this.env.native.publish(adoption);
		}
	}
	private desktop(path: string, input: unknown) {
		const value = this.env.links.status.desktop;
		if (!value) offline();
		this.require(value.cacheId);
		return this.env.links.call({
			machineId: value.machineId,
			requestId: randomUUID(),
			path,
			input,
		});
	}
	private remoteCall: HandoffCall = async (op) =>
		this.desktop("handoff.exchange", op);
	private localCall: HandoffCall = async (op) =>
		this.desk ? this.desk.call(op) : offline();
	private async recover() {
		if (this.moving || this.recovering || !this.desk) return;
		this.recovering = true;
		try {
			await recoverHandoff(this.localCall, this.remoteCall);
			await recoverHandoff(this.remoteCall, this.localCall);
			this.error = undefined;
		} catch (error) {
			this.error = problem(error);
		} finally {
			this.recovering = false;
			this.emit();
		}
	}
	describe(key: string) {
		const { links } = this.env;
		const remote = linkedPane(key);
		if (!remote) return this.env.sessions().get(key) ?? null;
		const catalog = links.status.catalog;
		if (!catalog || remote.machineId !== catalog.machineId) return null;
		return (
			catalog.sessions.find(
				(x) => x.key === remote.key && x.workspaceId === remote.workspaceId,
			) ?? null
		);
	}
	async move(input: MoveRequest) {
		const { links } = this.env;
		const pair = this.state?.pair;
		if (!pair || !links.status.desktop) offline();
		if (this.moving || this.recovering)
			throw new Error("Finish the current handoff first.");
		this.require(pair);
		const remote = linkedPane(input.key);
		const toDesktop = input.target === "desktop";
		const pc = links.status.catalog;
		if (
			!pc ||
			toDesktop === !!remote ||
			(remote && remote.machineId !== pc.machineId)
		)
			throw new Error("Choose the other computer.");
		const destination = toDesktop
			? pc.continuation?.workspaces
			: this.workspaces;
		if (!destination?.some((w) => w.id === input.workspaceId))
			throw new Error("Choose a workspace on the receiving computer.");
		const source = this.describe(input.key);
		if (!source) throw new Error("Reopen this conversation first.");
		if (
			input.expected &&
			(source.sessionId !== input.expected.sessionId ||
				source.provider !== input.expected.provider ||
				source.workspaceId !== input.expected.workspaceId)
		)
			throw new Error(
				"The original conversation changed. Open the menu again.",
			);
		this.moving = true;
		try {
			const result = await continueSession({
				source,
				workspaceId: input.workspaceId,
				target: input.target,
				local: this.localCall,
				desktop: this.remoteCall,
				guard: () => this.require(pair),
				update: (value) => {
					if (this.state?.pair === pair) {
						this.handoff = value;
						this.emit();
					}
				},
			});
			return summarize(result);
		} finally {
			this.moving = false;
			if (this.handoff?.phase === "error" && links.status.online)
				void this.recover();
		}
	}
	requestLaptop(key: string) {
		if (!this.state || !this.env.links.status.client) offline();
		this.require(this.state.pair);
		const s = this.env.sessions().get(key);
		if (!s || s.provider === "gemini")
			throw new Error("Choose a saved, supported session.");
		this.hostRequest = {
			id: randomUUID(),
			key: s.key,
			title: s.title,
			until: Date.now() + 120000,
		};
		this.emit(true);
	}
	async receive(op: LinkedCall) {
		const pair = this.state?.pair;
		if (!pair || !this.env.links.status.client || !this.desk) offline();
		this.require(pair);
		if (op.path === "handoff.exchange") {
			const result = await this.desk.call(op.input);
			if (
				this.hostRequest &&
				this.desk.records.some((r) => r.source.key === this.hostRequest?.key)
			) {
				this.hostRequest = undefined;
				this.emit(true);
			}
			return result;
		}
		if (op.path !== "folderSync.exchange") offline();
		const { grant, request } = folderEnvelope.parse(op.input);
		const binding = this.state?.share?.binding;
		if (!binding) offline();
		const guard = () => {
			this.require(pair);
			if (!this.valid(binding) || this.state?.share?.id !== grant)
				throw new Error(
					"Enable sharing for this workspace on the desktop first.",
				);
		};
		guard();
		this.remote ??= new FolderReplica(
			binding,
			join(this.storage, "desktop"),
			() => {
				clearTimeout(this.revisionTimer);
				this.revisionTimer = setTimeout(() => {
					this.revision++;
					this.emit(true);
				}, 600);
			},
		);
		return this.remote.call(request, guard);
	}
	private schedule(delay = 1000, force = false) {
		if (this.closed || !this.state?.sync?.enabled || !this.lastConnection)
			return;
		clearTimeout(this.scheduled);
		this.scheduled = setTimeout(() => {
			if (this.worker?.active || this.moving) {
				this.schedule(2000, force);
				return;
			}
			if (!this.state?.sync?.enabled || !this.lastConnection) return;
			void this.run({ action: force ? "refresh" : "scheduled" }).catch(
				() => {},
			);
		}, delay);
	}
	private createWorker(settings: SyncConfig) {
		const guard = () => {
			this.require(settings.peer);
			const workspace = this.env.links.status.catalog?.continuation?.workspace;
			if (
				!this.valid(settings.local) ||
				workspace?.grant !== settings.grant ||
				workspace.id !== settings.desktopId
			)
				throw new Error(
					"The folder pairing changed. Compare both folders again.",
				);
		};
		const worker = new FolderSync(settings, join(this.storage, "laptop"), {
			guard,
			changed: () => this.schedule(),
			update: (next) => {
				this.folder = this.lastConnection
					? next
					: { ...next, state: "waiting" };
				this.emit();
			},
			configure: (config) => {
				guard();
				this.persist({ sync: config });
			},
			desktop: async (op) => {
				guard();
				return this.desktop("folderSync.exchange", {
					grant: settings.grant,
					request: op,
				});
			},
		});
		return worker;
	}
	private async run(cmd: Parameters<FolderSync["run"]>[0]) {
		const settings = this.state?.sync;
		if (!settings) throw new Error("Compare the folders first.");
		this.worker ??= this.createWorker(settings);
		const worker = this.worker;
		try {
			await worker.run(cmd);
		} catch (error) {
			if (
				this.worker === worker &&
				this.state?.sync?.baseline === settings.baseline &&
				!worker.active
			) {
				this.folder = {
					...this.folder,
					state: this.lastConnection ? "error" : "waiting",
					message: problem(error),
				};
				this.emit();
			}
			throw error;
		}
	}
	inspect(input: InspectRequest) {
		const details = this.worker?.comparison;
		if (!details) throw new Error("Compare the folders again first.");
		return details.inspect(input);
	}
	preview(review: string, path: string) {
		if (!this.worker) throw new Error("Compare the folders again first.");
		return this.worker.preview(review, path);
	}
	get versionsDirectory() {
		if (!this.state) offline();
		return join(
			this.storage,
			this.env.links.status.client ? "desktop" : "laptop/incoming",
			"versions",
		);
	}
	async folders(cmd: FolderCommand) {
		const state = this.state;
		if (!state) offline();
		if (cmd.action === "unshare" || cmd.action === "share") {
			if (!this.env.links.status.client) offline();
			if (cmd.action === "share") {
				const choice = this.workspaces.find((w) => w.id === cmd.id);
				if (!choice) throw new Error("Choose a desktop workspace first.");
				const binding = await bindRoot(choice.id, choice.cwd);
				if (this.state !== state || !this.valid(binding)) offline();
				this.persist({ share: { id: randomUUID(), binding } });
			} else this.persist({ share: undefined });
			const old = this.remote;
			this.remote = undefined;
			this.emit(true);
			await old?.close();
			return;
		}
		if (!this.env.links.status.desktop) offline();
		if (cmd.action === "pause") {
			if (state.sync) this.persist({ sync: { ...state.sync, enabled: false } });
			this.stopFolder();
			this.folder = {
				...this.folder,
				enabled: false,
				state: "paused",
				report: undefined,
				message: undefined,
			};
			this.emit();
			return;
		}
		this.require(state.pair);
		if (cmd.action === "compare") {
			if (this.worker?.active || state.sync?.enabled)
				throw new Error("Pause syncing before changing folders.");
			const choice = this.workspaces.find((w) => w.id === cmd.id);
			const desk = this.env.links.status.catalog?.continuation?.workspace;
			if (!choice || !desk)
				throw new Error("Choose a shared workspace on each computer.");
			const root = await bindRoot(choice.id, choice.cwd);
			if (this.state !== state || !this.valid(root)) offline();
			const previous = state.sync;
			const keep =
				previous?.grant === desk.grant &&
				previous.local.id === root.id &&
				previous.local.identity === root.identity &&
				!relative(previous.local.cwd, root.cwd);
			const config = keep
				? previous
				: newConfig(root, state.pair, desk.grant, desk.id);
			this.stopFolder();
			this.persist({ sync: config });
		}
		await this.run(cmd);
	}
}
