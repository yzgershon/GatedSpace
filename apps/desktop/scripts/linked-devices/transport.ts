// Run under Node, the same TLS and HTTP/2 implementation used by Electron.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createServer, type Server } from "node:http";
import { setTimeout as wait } from "node:timers/promises";
import type { HostApi } from "../../src/main/lib/linked-devices/host";
import {
	emptyProfile,
	type LinkProfile,
	newIdentity,
} from "../../src/main/lib/linked-devices/identity";
import { DeviceLinks } from "../../src/main/lib/linked-devices/service";
import {
	dial,
	MAX_FRAME,
	request,
} from "../../src/main/lib/linked-devices/wire";
import { type HostCatalog, LINK_PORT } from "../../src/shared/linked-devices";

const host = { name: "Test desktop", id: "one", online: true, ip: "127.0.0.1" };
const laptop = {
	name: "Test laptop",
	id: "two",
	online: true,
	ip: "127.0.0.1",
};
const hostNet = async () => ({ self: host, peers: [laptop] });
const laptopNet = async () => ({ self: laptop, peers: [host] });

async function until(predicate: () => boolean, label: string, timeout = 6500) {
	const deadline = Date.now() + timeout;
	while (!predicate()) {
		if (Date.now() > deadline)
			throw new Error(`Timed out waiting for ${label}`);
		await wait(15);
	}
}

async function listen(server: Server) {
	server.listen(0, host.ip);
	await once(server, "listening");
	const address = server.address();
	assert(address && typeof address !== "string");
	return address.port;
}

async function run() {
	assert.notEqual(
		LINK_PORT,
		41823,
		"Installed apps must not connect to the portable preview",
	);
	const temp = createServer();
	const port = await listen(temp);
	await new Promise<void>((resolve) => temp.close(() => resolve()));
	const workspace = createServer((req, res) => {
		if (req.headers.authorization !== "Bearer desktop-only")
			return res.writeHead(401).end();
		const parts: Buffer[] = [];
		req.on("data", (part) => parts.push(part));
		req.on("end", () => {
			res.setHeader("content-type", "application/json");
			res.end(
				JSON.stringify({
					path: req.url,
					verb: req.method,
					body: Buffer.concat(parts).toString(),
				}),
			);
		});
	});
	workspace.on("upgrade", (req, socket) => {
		assert.equal(req.headers.authorization, "Bearer desktop-only");
		assert.equal(req.url, "/terminal/sample?workspaceId=one");
		const accept = createHash("sha1")
			.update(
				req.headers["sec-websocket-key"] +
					"258EAFA5-E914-47DA-95CA-C5AB0DC85B11",
			)
			.digest("base64");
		socket.write(
			"HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " +
				accept +
				"\r\n\r\n",
		);
		socket.on("error", () => socket.destroy());
		socket.on("data", (frame) => {
			if ((frame[0] & 15) !== 1) {
				socket.destroy();
				return;
			}
			const decoded = Buffer.from(frame.subarray(6));
			for (let i = 0; i < decoded.length; i++) decoded[i] ^= frame[2 + (i % 4)];
			socket.write(
				Buffer.concat([Buffer.from([0x81, decoded.length]), decoded]),
			);
		});
	});
	const servicePort = await listen(workspace);
	let desktopVault = emptyProfile;
	let laptopVault = emptyProfile;
	const catalog: HostCatalog = { machineId: "desktop", sessions: [] };
	const subscribers = new Set<(value: unknown) => void>();
	let catalogChanged = () => {};
	let writes = 0;
	let latest = "Waiting";
	const api: HostApi = {
		machineId: "desktop",
		workspace: () => ({
			machineId: "desktop",
			port: servicePort,
			secret: "desktop-only",
		}),
		catalog: () => catalog,
		onCatalogChanged: (listener) => {
			catalogChanged = listener;
			return () => {
				catalogChanged = () => {};
			};
		},
		agents: {
			call: async (op) => {
				if (op.path === "codexSession.earlier") return latest;
				if (op.path === "test.write") writes++;
				if (op.path === "test.delay") {
					writes++;
					await wait(300);
				}
				return op.input;
			},
			subscribe: async (op, handler) => {
				subscribers.add(handler);
				handler(latest);
				if (op.path === "claudeSession.stream") {
					// Live events can arrive synchronously behind a large replay.
					handler("first");
					handler("second");
				}
				return () => {
					subscribers.delete(handler);
				};
			},
		},
	};
	const createHost = () =>
		new DeviceLinks({
			port,
			api,
			network: hostNet,
			profile: desktopVault,
			save: (p: LinkProfile) => {
				desktopVault = p;
			},
		});
	const createLaptop = () =>
		new DeviceLinks({
			port,
			api: { ...api, machineId: "laptop" },
			network: laptopNet,
			profile: laptopVault,
			save: (p: LinkProfile) => {
				laptopVault = p;
			},
		});
	let a = createHost();
	let b = createLaptop();
	const currentCache = () => b.status.desktop?.cacheId;
	const operation = {
		machineId: "desktop",
		path: "test.write",
		input: { text: "こんにちは 💜" },
	};
	try {
		await a.start();
		assert.equal(a.status.listening, false);
		await assert.rejects(async () => b.call(operation));
		const accepting = a.allowPairing();
		await assert.rejects(() => a.pairTo(laptop.id), /current pairing/);
		await accepting;
		assert(a.status.listening, a.status.error ?? "Not listening");
		await b.pairTo(host.id);
		await until(
			() => !!a.status.challenge && !!b.status.challenge,
			`code ${b.status.error}`,
		);
		assert.equal(a.status.challenge?.code, b.status.challenge?.code);
		assert.throws(() => a.confirm("expired"));
		const first = b.status.challenge;
		assert(first);
		b.confirm(first.id);
		await wait(25);
		assert(!b.status.online && !a.status.client);
		a.cancelPairing();
		await until(() => !b.status.challenge, "cancel");
		assert(!a.status.client && !b.status.desktop && !a.status.listening);
		await a.allowPairing();
		await b.pairTo(host.id);
		await until(
			() => !!a.status.challenge && !!b.status.challenge,
			"second code",
		);
		const hostChallenge = a.status.challenge;
		const laptopChallenge = b.status.challenge;
		assert(hostChallenge && laptopChallenge);
		a.confirm(hostChallenge.id);
		assert(!a.status.client);
		b.confirm(laptopChallenge.id);
		await until(() => b.status.online && a.status.clientConnected, "online");
		const originalCache = currentCache();
		assert(originalCache);
		await assert.rejects(() => b.allowPairing(), /current computer link/);
		await assert.rejects(() => a.pairTo(laptop.id), /current computer link/);
		assert(!b.status.listening && a.status.clientConnected);
		assert(!JSON.stringify(b.status).includes("PRIVATE KEY"));
		assert(!JSON.stringify(b.status).includes("desktop-only"));
		assert(!JSON.stringify(a.status).includes("fingerprint"));
		console.log(
			"PASS  both approvals, cancellation, encrypted link, credential isolation",
		);
		const rogue = await dial(
			laptop.ip,
			{ ip: host.ip, port },
			await newIdentity(),
			host,
		);
		const unauthorized = request(rogue, "/catalog");
		unauthorized.end();
		const [response] = await once(unauthorized, "response");
		assert.equal(response[":status"], 403);
		rogue.destroy();
		await assert.rejects(async () =>
			b.call({ ...operation, machineId: "laptop" }),
		);
		assert.deepEqual(await b.call(operation), operation.input);
		assert.equal(writes, 1);
		catalog.sessions.push({
			provider: "claude",
			workspaceId: "ws",
			key: `pane-${crypto.randomUUID()}`,
			title: "A conversation",
		});
		catalogChanged();
		await until(() => b.status.catalog?.sessions.length === 1, "catalog");
		console.log("PASS  unknown client blocked, host pinned, catalog and RPC");
		const proxy = b.status.proxy;
		assert(proxy);
		const url = `${proxy.url}/trpc/workspace.list`;
		const headers = { authorization: `Bearer ${proxy.token}` };
		assert.equal((await fetch(url)).status, 403);
		assert.equal((await fetch(`${url},auth.token`, { headers })).status, 403);
		assert.equal(
			(await fetch(`${proxy.url}/trpc/terminal.daemon.restart`, { headers }))
				.status,
			403,
		);
		assert.equal((await fetch(url, { headers })).status, 200);
		const body = JSON.stringify(operation.input);
		assert.deepEqual(
			await (
				await fetch(`${proxy.url}/trpc/filesystem.writeFile`, {
					method: "POST",
					headers,
					body,
				})
			).json(),
			{ path: "/trpc/filesystem.writeFile", verb: "POST", body },
		);
		const ws = new WebSocket(
			proxy.url.replace("http:", "ws:") +
				"/terminal/sample?token=" +
				proxy.token +
				"&workspaceId=one",
		);
		await once(ws, "open");
		ws.send("hello!");
		const [msg] = await once(ws, "message");
		assert.equal(msg.data, "hello!");
		ws.close();
		console.log(
			"PASS  loopback authentication, mixed batch deny, file write and terminal WebSocket",
		);
		const timeline: unknown[] = [];
		const detach = b.observe(
			{ ...operation, path: "codexSession.stream" },
			(event) => {
				if (event.type === "data") timeline.push(event.value);
			},
		);
		await until(() => timeline.length === 1, "initial transcript");
		latest = "🎨".repeat(80_000);
		for (const send of subscribers) send(latest);
		await until(() => timeline.at(-1) === latest, "large snapshot");
		latest += "x";
		for (const send of subscribers) send(latest);
		await until(() => timeline.at(-1) === latest, "delta");
		const unknown = assert.rejects(
			b.call({ ...operation, path: "test.delay" }),
			/before confirming/,
		);
		await until(() => writes === 2, "ambiguous delivery");
		assert(!a.status.keepAwake);
		assert.throws(() => b.setKeepAwake(true), /Pair a laptop first/);
		a.setKeepAwake(true);
		assert(a.status.keepAwake);
		a.setHosting(false);
		await unknown;
		await until(() => !b.status.online && subscribers.size === 0, "disconnect");
		assert.equal((await fetch(url, { headers })).status, 503);
		await assert.rejects(async () => b.call(operation));
		latest = "Finished on desktop while laptop away";
		a.setHosting(true);
		await until(() => a.status.listening, "host resume");
		b.reconnect();
		await until(
			() => b.status.online && timeline.at(-1) === latest,
			"catch up",
		);
		detach();
		await until(() => subscribers.size === 0, "detach");
		assert.equal(writes, 2);
		console.log(
			"PASS  320KB Unicode replay, disconnection, no write retries, reattach and detach",
		);
		// Opening a session sends only a pane key. Its *response* can exceed
		// the request limit even before the user types a single character.
		latest = "a".repeat(MAX_FRAME + 16);
		const large = { ...operation, path: "codexSession.stream" };
		let received = 0;
		let last = "";
		let sessionError = "";
		const stopLarge = b.observe(large, (event) => {
			if (event.type === "error") sessionError = event.message;
			else {
				received++;
				last = String(event.value);
			}
		});
		await until(
			() => !!sessionError || received === 1,
			"session over 32 MiB",
			15000,
		);
		assert.equal(sessionError, "");
		assert(last === latest);
		latest += "🛰️\nnew output";
		for (const send of subscribers) send(latest);
		await until(() => last === latest, "small update to large session");
		assert.equal(received, 2);
		assert(
			(await b.call({ ...large, path: "codexSession.earlier" })) === latest,
		);
		await assert.rejects(
			b.call({ ...operation, input: { images: [latest] } }),
			/Attachments are too large/,
		);
		let rejected = "";
		const stopInvalid = b.observe(
			{ ...large, input: { images: [latest] } },
			(event) => {
				if (event.type === "error") rejected = event.message;
			},
		);
		await until(() => !!rejected, "oversized observation");
		assert.match(rejected, /Attachments are too large/);
		stopInvalid();
		assert(b.status.online && subscribers.size === 1);
		assert.equal(writes, 2);
		stopLarge();
		await until(() => subscribers.size === 0, "large session detach");
		console.log(
			"PASS  large initial session, small live delta, earlier history and unchanged upload limit",
		);
		const replay: unknown[] = [];
		const stopReplay = b.observe(
			{ ...operation, path: "claudeSession.stream" },
			(event) => {
				if (event.type === "data") replay.push(event.value);
				else sessionError = event.message;
			},
		);
		await until(
			() => !!sessionError || replay.length === 3,
			"ordered replay",
			15000,
		);
		assert.equal(sessionError, "");
		assert(replay[0] === latest);
		assert.deepEqual(replay.slice(1), ["first", "second"]);
		stopReplay();
		await until(() => subscribers.size === 0, "replay detach");
		assert(b.status.online && a.status.clientConnected);
		console.log(
			"PASS  live events follow a large replay in order without dropping the connection",
		);
		b.dispose();
		a.dispose();
		a = createHost();
		b = createLaptop();
		await a.start();
		await until(() => a.status.listening, "saved host pin");
		await b.start();
		await until(() => b.status.online, "app restart");
		assert.equal(currentCache(), originalCache);
		assert(a.status.keepAwake);
		// A renderer reload tears down the catalog and the workspace socket
		// together. Exercise the native TLS close path before the next dial.
		for (let i = 0; i < 6; i++) {
			const address = b.status.proxy;
			assert(address);
			const socket = new WebSocket(
				address.url.replace("http:", "ws:") +
					"/terminal/sample?token=" +
					address.token +
					"&workspaceId=one",
			);
			await once(socket, "open");
			const closed = new Promise<void>((resolve) =>
				socket.addEventListener("close", () => resolve(), { once: true }),
			);
			b.dispose();
			await closed;
			await until(() => !a.status.clientConnected, "laptop window closed");
			b = createLaptop();
			await b.start();
			await until(
				() => b.status.online && a.status.clientConnected,
				"laptop reopened",
			);
		}
		assert.equal(writes, 2);
		assert.equal(subscribers.size, 0);
		a.workspaceUnavailable();
		await until(() => !b.status.online, "desktop layout released");
		b.reconnect();
		await until(() => b.status.online, "desktop layout restored");
		console.log(
			"PASS  six client reloads with an open socket and desktop disconnect",
		);
		a.revoke();
		assert(!a.status.keepAwake);
		await until(() => !b.status.online, "revocation");
		assert(!a.status.listening && !a.status.client);
		b.forget();
		assert(!b.status.proxy && !b.status.desktop);
		await a.allowPairing();
		await b.pairTo(host.id);
		await until(
			() => !!a.status.challenge && !!b.status.challenge,
			"new pairing",
		);
		const nextHost = a.status.challenge;
		const nextClient = b.status.challenge;
		assert(nextHost && nextClient);
		a.confirm(nextHost.id);
		b.confirm(nextClient.id);
		await until(
			() => b.status.online && a.status.clientConnected,
			"new pair online",
		);
		const newCache = currentCache();
		assert(newCache && newCache !== originalCache);
		console.log(
			"PASS  pairing the same PCs again creates an independent offline cache",
		);
		a.revoke();
		b.forget();
		console.log(
			"PASS  persistent pairing, stop hosting, revocation and forgetting",
		);
	} catch (error) {
		console.error("Connection status", a.status.error, b.status.error);
		throw error;
	} finally {
		a.dispose();
		b.dispose();
		workspace.close();
		workspace.closeAllConnections();
	}
}

const fail = setTimeout(() => {
	console.error("Transport test timed out");
	process.exit(1);
}, 70_000);
run()
	.then(() => clearTimeout(fail))
	.catch((error) => {
		console.error(error);
		process.exit(1);
	});
