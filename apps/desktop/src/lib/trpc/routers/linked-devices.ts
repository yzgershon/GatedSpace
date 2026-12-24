import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { observable } from "@trpc/server/observable";
import {
	app,
	BrowserWindow,
	dialog,
	powerMonitor,
	powerSaveBlocker,
	safeStorage,
	session,
	shell,
} from "electron";
import { SUPERSET_HOME_DIR } from "main/lib/app-environment";
import { SyncVault } from "main/lib/continuity/vault";
import { createDesktopAgents } from "main/lib/linked-devices/agents";
import type { LinkedEvent } from "main/lib/linked-devices/client";
import {
	internalRoutes,
	LinkedContinuation,
} from "main/lib/linked-devices/continuation/coordinator";
import { nativeBridge } from "main/lib/linked-devices/continuation/native";
import { emptyProfile, profileSchema } from "main/lib/linked-devices/identity";
import { DeviceLinks } from "main/lib/linked-devices/service";
import { APP_SESSION_PARTITION } from "main/lib/permissions-policy/permissions-policy";
import {
	inspectRequest,
	moveRequest,
	previewConflict,
	syncCommand,
} from "shared/linked-continuation";
import {
	type LinkedStatus,
	linkedCallSchema,
	type PublishedLayout,
	paneKeySchema,
	publishedLayoutSchema,
} from "shared/linked-devices";
import { fullAccess, modeRequest, resolveModeTarget } from "shared/linked-mode";
import { z } from "zod";
import { publicProcedure, router } from "..";

function createLinkService(organizationId: string) {
	// Separate trust and private keys across local organizations. Each machine
	// belongs to its own organization, so IDs never have to match across PCs.
	const scope = createHash("sha256").update(organizationId).digest("hex");
	const vault = new SyncVault(
		join(SUPERSET_HOME_DIR, "linked-devices", scope),
		() => safeStorage,
	);
	const file = "computers.vault";
	// A fresh install doesn't touch the OS keychain, run discovery, open
	// sockets or generate a device certificate until the user opts in.
	const profile = existsSync(join(vault.directory, file))
		? vault.readDocument(file, profileSchema, emptyProfile)
		: emptyProfile;
	const agents = createDesktopAgents(() => links.layoutChanged());
	const links: DeviceLinks = new DeviceLinks({
		profile,
		save: (data) => vault.writeDocument(file, data),
		api: {
			...agents.api,
			catalog: () => ({
				...agents.api.catalog(),
				continuation: continuation.features,
			}),
			agents: {
				...agents.api.agents,
				call: (op) =>
					internalRoutes.has(op.path)
						? continuation.receive(op)
						: agents.api.agents.call(op),
			},
		},
	});
	const continuation: LinkedContinuation = new LinkedContinuation({
		links,
		vault,
		workspaces: agents.workspaces,
		sessions: agents.sessions,
		notify: agents.notify,
		native: nativeBridge(agents),
	});
	// Keep the display free to sleep. Do not touch Windows power settings,
	// and never acquire a blocker on a client-only laptop or on battery.
	let blocker: number | undefined;
	const release = () => {
		if (blocker === undefined) return;
		powerSaveBlocker.stop(blocker);
		blocker = undefined;
	};
	const syncPower = () => {
		const { hosting, keepAwake } = links.status;
		if (!hosting || !keepAwake || powerMonitor.isOnBatteryPower()) {
			release();
		} else if (blocker === undefined) {
			blocker = powerSaveBlocker.start("prevent-app-suspension");
		}
	};
	const offPower = links.subscribe(syncPower);
	const wake = () => {
		syncPower();
		links.reconnect();
	};
	powerMonitor.on("on-battery", release);
	powerMonitor.on("on-ac", syncPower);
	powerMonitor.on("resume", wake);
	const dispose = () => {
		app.off("will-quit", dispose);
		powerMonitor.off("resume", wake);
		powerMonitor.off("on-battery", release);
		powerMonitor.off("on-ac", syncPower);
		offPower();
		release();
		continuation.dispose();
		links.dispose();
		agents.dispose();
	};
	app.once("will-quit", dispose);
	syncPower();
	void links.start();
	return {
		links,
		continuation,
		status: (): LinkedStatus => ({
			...links.status,
			continuation: continuation.status,
		}),
		organizationId,
		dispose,
		watchers: 0,
		publish(layout: PublishedLayout) {
			if (layout.organizationId && layout.organizationId !== organizationId)
				throw new Error("The active organization has changed.");
			if (!layout.organizationId) links.workspaceUnavailable();
			agents.publish(layout);
			continuation.publish(layout);
		},
	};
}
let instance: ReturnType<typeof createLinkService> | undefined;
function service() {
	if (!instance) throw new Error("Open a workspace before linking computers.");
	return instance;
}

export function createLinkedDevicesRouter() {
	return router({
		status: publicProcedure.query(() => service().status()),
		moveSource: publicProcedure
			.input(z.string().min(1).max(512))
			.query(({ input }) => service().continuation.describe(input)),
		continueOn: publicProcedure
			.input(moveRequest)
			.mutation(({ input }) => service().continuation.move(input)),
		requestLaptop: publicProcedure
			.input(paneKeySchema)
			.mutation(({ input }) => service().continuation.requestLaptop(input)),
		folderSync: publicProcedure
			.input(syncCommand)
			.mutation(({ input }) => service().continuation.folders(input)),
		comparison: publicProcedure
			.input(inspectRequest)
			.query(({ input }) => service().continuation.inspect(input)),
		conflictText: publicProcedure
			.input(previewConflict)
			.query(({ input }) =>
				service().continuation.preview(input.review, input.path),
			),
		openSyncVersions: publicProcedure.mutation(async () => {
			const directory = service().continuation.versionsDirectory;
			if (!existsSync(directory)) return false;
			const error = await shell.openPath(directory);
			if (error) throw new Error("Could not open the saved versions folder.");
			return true;
		}),
		watch: publicProcedure
			.input(
				z.object({
					organizationId: publishedLayoutSchema.shape.organizationId.unwrap(),
				}),
			)
			.subscription(({ input }) =>
				observable<LinkedStatus>((emit) => {
					if (instance && instance.organizationId !== input.organizationId) {
						instance.dispose();
						instance = undefined;
					}
					instance ??= createLinkService(input.organizationId);
					const owner = instance;
					owner.watchers++;
					const { links } = owner;
					emit.next(owner.status());
					const detach = links.subscribe(() => emit.next(owner.status()));
					return () => {
						detach();
						if (--owner.watchers === 0 && instance === owner) {
							instance = undefined;
							owner.dispose();
						}
					};
				}),
			),
		discover: publicProcedure.query(() => service().links.discover()),
		allow: publicProcedure.mutation(() => service().links.allowPairing()),
		pair: publicProcedure
			.input(z.object({ id: z.string().min(1).max(128) }))
			.mutation(({ input }) => service().links.pairTo(input.id)),
		confirm: publicProcedure
			.input(z.object({ id: z.uuid() }))
			.mutation(({ input }) => service().links.confirm(input.id)),
		cancel: publicProcedure.mutation(() => service().links.cancelPairing()),
		host: publicProcedure
			.input(z.boolean())
			.mutation(({ input }) => service().links.setHosting(input)),
		keepAwake: publicProcedure
			.input(z.boolean())
			.mutation(({ input }) => service().links.setKeepAwake(input)),
		reconnect: publicProcedure.mutation(() => service().links.reconnect()),
		persistView: publicProcedure.mutation(() => {
			if (service().links.status.desktop)
				session.fromPartition(APP_SESSION_PARTITION).flushStorageData();
		}),
		revoke: publicProcedure.mutation(() => service().links.revoke()),
		forget: publicProcedure.mutation(() => service().links.forget()),
		publish: publicProcedure
			.input(publishedLayoutSchema)
			.mutation(({ input }) => service().publish(input)),
		changeSessionMode: publicProcedure
			.input(
				z.object({
					machineId: z.string().min(1).max(48),
					request: modeRequest,
				}),
			)
			.mutation(async ({ input: { machineId, request } }) => {
				const { links } = service();
				const target = () => {
					const { desktop, online, catalog } = links.status;
					if (
						!online ||
						desktop?.machineId !== machineId ||
						catalog?.machineId !== machineId ||
						!catalog.workspaceReady ||
						!catalog.supportsSessionModes
					)
						throw new Error(
							"Reconnect and update GatedSpace on both computers to change permissions.",
						);
					const ref = resolveModeTarget(
						request,
						catalog.sessions.find((s) => s.key === request.key),
					);
					return { desktop, ref };
				};
				const { desktop, ref } = target();
				const elevated = fullAccess(request.mode);
				if (elevated) {
					const window = BrowserWindow.getFocusedWindow();
					if (!window)
						throw new Error("Focus GatedSpace to confirm Full access.");
					// Even if the same computer reconnects, a prompt from the old
					// connection must not authorize an operation on the new one.
					let disconnected = false;
					const stop = links.subscribe(() => {
						if (!links.status.online) disconnected = true;
					});
					try {
						const result = await dialog.showMessageBox(window, {
							type: "warning",
							title: "GatedSpace",
							message: `Allow Full access on ${desktop.name}?`,
							detail: `${request.provider === "claude" ? "Claude" : "Codex"} can run commands and edit files outside this workspace without asking you first. This applies only to “${ref.title}” on ${desktop.name}. You can change it back in Permissions.`,
							buttons: ["Cancel", "Allow Full access"],
							defaultId: 0,
							cancelId: 0,
							noLink: true,
						});
						if (result.response !== 1) return { applied: false };
						if (disconnected)
							throw new Error(
								"The desktop reconnected. Select Full access again.",
							);
					} finally {
						stop();
					}
				}
				if (
					service().links !== links ||
					target().desktop.cacheId !== desktop.cacheId
				)
					throw new Error(
						"The linked computer changed. Reopen this conversation.",
					);
				const reply = await links.call({
					machineId,
					requestId: randomUUID(),
					path: "linkedSession.mode",
					input: { request, confirmed: elevated },
				});
				if (z.object({ mode: z.string() }).parse(reply).mode !== request.mode)
					throw new Error(
						"The desktop did not confirm this change. Check the current mode.",
					);
				return { applied: true };
			}),
		forward: publicProcedure.input(linkedCallSchema).mutation(({ input }) => {
			if (internalRoutes.has(input.path) || input.path === "linkedSession.mode")
				throw new Error("Use the linked computer controls.");
			return service().links.call(input);
		}),
		observe: publicProcedure
			.input(linkedCallSchema)
			.subscription(({ input }) =>
				observable<LinkedEvent>((emit) =>
					service().links.observe(input, (value) => emit.next(value)),
				),
			),
	});
}
