import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { observable } from "@trpc/server/observable";
import {
	app,
	powerMonitor,
	powerSaveBlocker,
	safeStorage,
	session,
} from "electron";
import { SUPERSET_HOME_DIR } from "main/lib/app-environment";
import { SyncVault } from "main/lib/continuity/vault";
import { createDesktopAgents } from "main/lib/linked-devices/agents";
import type { LinkedEvent } from "main/lib/linked-devices/client";
import { emptyProfile, profileSchema } from "main/lib/linked-devices/identity";
import { DeviceLinks } from "main/lib/linked-devices/service";
import { APP_SESSION_PARTITION } from "main/lib/permissions-policy/permissions-policy";
import {
	type LinkedStatus,
	linkedCallSchema,
	type PublishedLayout,
	publishedLayoutSchema,
} from "shared/linked-devices";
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
	const links = new DeviceLinks({
		profile,
		save: (data) => vault.writeDocument(file, data),
		api: agents.api,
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
		links.dispose();
		agents.dispose();
	};
	app.once("will-quit", dispose);
	syncPower();
	void links.start();
	return {
		links,
		organizationId,
		dispose,
		watchers: 0,
		publish(layout: PublishedLayout) {
			if (layout.organizationId && layout.organizationId !== organizationId)
				throw new Error("The active organization has changed.");
			if (!layout.organizationId) links.workspaceUnavailable();
			agents.publish(layout);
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
		status: publicProcedure.query(() => service().links.status),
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
					emit.next(links.status);
					const detach = links.subscribe(() => emit.next(links.status));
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
		forward: publicProcedure
			.input(linkedCallSchema)
			.mutation(({ input }) => service().links.call(input)),
		observe: publicProcedure
			.input(linkedCallSchema)
			.subscription(({ input }) =>
				observable<LinkedEvent>((emit) =>
					service().links.observe(input, (value) => emit.next(value)),
				),
			),
	});
}
