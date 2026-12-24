// Exercise the production HTTP/2 transport and both coordinators with two
// temporary, empty profiles. Run under Node after bundling for target=node.
import assert from "node:assert/strict";
import { randomUUID, X509Certificate } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { LinkedContinuation } from "../../src/main/lib/linked-devices/continuation/coordinator";
import type { NativeBridge } from "../../src/main/lib/linked-devices/continuation/handoff";
import {
	transcriptSink,
	transcriptSource,
} from "../../src/main/lib/linked-devices/continuation/history";
import { assertCanWrite } from "../../src/main/lib/linked-devices/continuation/write-guard";
import {
	emptyProfile,
	type Identity,
	newIdentity,
} from "../../src/main/lib/linked-devices/identity";
import type { LinkNetwork } from "../../src/main/lib/linked-devices/network";
import { DeviceLinks } from "../../src/main/lib/linked-devices/service";
import { linkedPaneId, type SessionRef } from "../../src/shared/linked-devices";

export const fingerprint = (value: Identity) =>
	new X509Certificate(value.cert).fingerprint256;
async function until(check: () => boolean | Promise<boolean>, name: string) {
	const limit = Date.now() + 24000;
	while (!(await check())) {
		if (Date.now() > limit) throw new Error(`Timed out waiting for ${name}`);
		await wait(80);
	}
}
const blob = Buffer.alloc(2300000, 0xa5);
export async function example(
	side: "laptop" | "desktop",
	port: number,
	identity: Identity,
	other: string,
	network: LinkNetwork,
	finished = () => {},
) {
	const desktop = side === "desktop";
	const root = await mkdtemp(join(tmpdir(), "gs-link-fixture-"));
	const cwd = join(root, "project"),
		work = join(cwd, "work");
	await mkdir(work, { recursive: true });
	const data = (name: string) => join(work, name);
	const read = (name: string) => readFile(data(name), "utf8");
	const write = (name: string, value: string | Buffer) =>
		writeFile(data(name), value);
	const original: SessionRef = {
		key: `pane-${randomUUID()}`,
		provider: "codex",
		workspaceId: side,
		title: "Example session",
		status: "idle",
		sessionId: randomUUID(),
	};
	const sessions = new Map<string, SessionRef>();
	const transcript = (ref: SessionRef) => join(root, `${ref.key}.jsonl`);
	const file = transcript(original);
	const body = JSON.stringify({
		type: "event_msg",
		payload: {
			type: "item_completed",
			item: {
				type: "UserMessage",
				content: [{ type: "text", text: "Test message 🌕" }],
			},
		},
	});
	if (!desktop) {
		sessions.set(original.key, original);
		await writeFile(
			file,
			JSON.stringify({
				type: "session_meta",
				payload: { id: original.sessionId, cwd, history_mode: "paginated" },
			}) +
				"\n" +
				body +
				"\n",
		);
		await write("data.bin", blob);
	}
	await write(`${side}.md`, side);
	await write("shared.md", "base");
	await write("conflicting.txt", side);
	await write(".env", side);
	let received = 0;
	const native: NativeBridge = {
		export: async (ref) => {
			const source = sessions.get(ref.key);
			assert(source?.sessionId && source.sessionId === ref.sessionId);
			return {
				source,
				input: await transcriptSource({
					provider: "codex",
					file: transcript(source),
					id: source.sessionId,
					cwd,
					parent: () => null,
				}),
			};
		},
		verify: async (ref) => {
			assert(sessions.has(ref.key));
		},
		import: async (offer) => {
			const ref: SessionRef = {
				...original,
				sessionId: randomUUID(),
				key: `pane-${randomUUID()}`,
			};
			assert.equal(offer.workspaceId, side);
			assert.equal(offer.source.provider, "codex");
			assert(offer.source.sessionId && ref.sessionId);
			const output = await transcriptSink({
				destination: transcript(ref),
				cwd,
				provider: "codex",
				id: ref.sessionId,
				sourceId: offer.source.sessionId,
			});
			return {
				ref,
				output,
				verify: async () => {
					const [a, b] = (await readFile(transcript(ref), "utf8"))
						.trim()
						.split("\n")
						.map((x) => JSON.parse(x));
					assert.equal(a.payload.id, ref.sessionId);
					assert.equal(a.payload.cwd, cwd);
					assert.equal(b.payload.item.content[0].text, "Test message 🌕");
				},
			};
		},
		publish: (ref) => {
			sessions.set(ref.key, ref);
			received++;
			notify();
		},
	};
	const peer = {
		name: network.peers[0].name,
		id: network.peers[0].id,
		fingerprint: other,
	};
	const listeners = new Set<() => void>();
	function notify() {
		for (const listener of listeners) listener();
	}
	const links: DeviceLinks = new DeviceLinks({
		port,
		profile: {
			...emptyProfile,
			identity,
			hosting: desktop,
			client: desktop ? peer : null,
			desktop: desktop
				? null
				: { ...peer, cacheId: randomUUID(), machineId: "desktop" },
		},
		network: async () => network,
		save: () => {},
		api: {
			machineId: side,
			workspace: () => null,
			catalog: () => ({
				machineId: side,
				workspaceReady: true,
				continuation: coordinator.features,
				sessions: [...sessions.values()],
			}),
			onCatalogChanged: (fn) => {
				listeners.add(fn);
				return () => listeners.delete(fn);
			},
			agents: {
				subscribe: async () => {
					throw new Error("no subscriptions");
				},
				call: async (op) => {
					if (op.path !== "fixture.action") return coordinator.receive(op);
					assert(desktop);
					switch (op.input) {
						case "check":
							return {
								laptop: existsSync(data("laptop.md"))
									? await read("laptop.md")
									: null,
								conflict: await read("conflicting.txt"),
								excluded: await read(".env"),
								binary:
									existsSync(data("data.bin")) &&
									(await readFile(data("data.bin"))).equals(blob),
								shared: await read("shared.md"),
								received,
								retired: coordinator.status.moved.length,
							};
						case "edit":
							await write("desktop.md", "edited on the desktop");
							return true;
						case "race":
							await write("shared.md", "desktop version");
							return true;
						case "done":
							setTimeout(finished, 500);
							return true;
						default:
							throw new Error("Unknown fixture action");
					}
				},
			},
		},
	});
	const coordinator: LinkedContinuation = new LinkedContinuation({
		links,
		notify,
		native,
		sessions: () => sessions,
		workspaces: () => [{ id: side, cwd, project: "Example", name: side }],
		vault: {
			directory: root,
			readDocument: (_name, _schema, defaultValue) => defaultValue,
			writeDocument: () => {},
		},
	});
	const close = async () => {
		coordinator.dispose();
		links.dispose();
		if (root.startsWith(join(tmpdir(), "gs-link-fixture-")))
			await rm(root, { recursive: true, force: true, maxRetries: 3 });
	};
	try {
		coordinator.publish({
			organizationId: "fixture",
			workspaceIds: [side],
			sessions: [...sessions.values()],
		});
		if (desktop) await coordinator.folders({ action: "share", id: "desktop" });
		await links.start();
		if (desktop)
			await until(() => links.status.listening, "temporary desktop host");
		return {
			links,
			coordinator,
			close,
			original,
			read,
			write,
			received: () => received,
		};
	} catch (error) {
		await close();
		throw error;
	}
}

export async function exercise(device: Awaited<ReturnType<typeof example>>) {
	const { links, coordinator: sync, original, read, write, received } = device;
	const call = async (input: string) =>
		links.call({
			machineId: "desktop",
			path: "fixture.action",
			input,
			requestId: randomUUID(),
		}) as Promise<Record<string, unknown>>;
	const state = () => sync.status.folders;
	await until(
		() => !!links.status.catalog?.continuation?.workspace,
		"desktop share",
	);
	await sync.folders({ action: "compare", id: "laptop" });
	const report = state().report;
	assert(
		report &&
			report.conflict === 1 &&
			report.laptop === 2 &&
			report.desktop === 1,
		JSON.stringify(state()),
	);
	assert.equal((await call("check")).laptop, null);
	await sync.folders({
		action: "enable",
		review: report.id,
		selection: ["work"],
	});
	assert.equal(state().state, "ready", JSON.stringify(state()));
	const after = await call("check");
	assert.equal(after.excluded, "desktop");
	assert.equal(after.laptop, "laptop");
	assert.equal(after.binary, true);
	assert.equal(after.conflict, "desktop");
	assert.equal(await read("conflicting.txt"), "laptop");
	assert.equal(await read("desktop.md"), "desktop");
	await write("laptop.md", "edited on the laptop");
	await until(
		async () => (await call("check")).laptop === "edited on the laptop",
		"automatic laptop write",
	);
	await call("edit");
	await until(
		async () => (await read("desktop.md")) === "edited on the desktop",
		"automatic desktop write",
	);
	await write("shared.md", "laptop version");
	await call("race");
	await until(() => state().report?.conflict === 2, "concurrent edits");
	assert.equal(await read("shared.md"), "laptop version");
	assert.equal((await call("check")).shared, "desktop version");
	await sync.folders({ action: "pause" });
	await write("laptop.md", "paused");
	const first = await sync.move({
		key: original.key,
		target: "desktop",
		workspaceId: "desktop",
	});
	assert.throws(() => assertCanWrite(original.key));
	await until(
		() => !!links.status.catalog?.sessions.find((x) => x.key === first.to),
		"new pane",
	);
	const back = await sync.move({
		key: linkedPaneId("desktop", "desktop", first.to),
		target: "laptop",
		workspaceId: "laptop",
	});
	assert.equal(back.from, first.to);
	assertCanWrite(back.to);
	assert.equal(received(), 1);
	const done = await call("check");
	assert.equal(done.received, 1);
	assert.equal(done.retired, 2);
	assert.equal(done.laptop, "edited on the laptop");
	await call("done");
	return {
		review: true,
		multipacket: blob.length,
		watched: ["laptop", "desktop"],
		conflicts: 2,
		excluded: true,
		paused: true,
		handoffs: ["desktop", "laptop"],
	};
}

export async function loopback() {
	const server = createServer();
	const port = await new Promise<number>((resolve) =>
		server.listen(0, "127.0.0.1", () => {
			const addr = server.address();
			assert(addr && typeof addr !== "string");
			server.close(() => resolve(addr.port));
		}),
	);
	const a = { ip: "127.0.0.1", id: "desktop", name: "Desktop", online: true },
		b = { ...a, id: "laptop", name: "Laptop" };
	const x = await newIdentity(),
		y = await newIdentity();
	const host = await example("desktop", port, x, fingerprint(y), {
		self: a,
		peers: [b],
	});
	try {
		const client = await example("laptop", port, y, fingerprint(x), {
			self: b,
			peers: [a],
		});
		try {
			console.log(await exercise(client));
		} finally {
			await client.close();
		}
	} finally {
		await host.close();
	}
}
if (require.main === module && !process.argv.includes("--separate"))
	loopback().catch((error) => {
		console.error(error);
		process.exitCode = 1;
	});
