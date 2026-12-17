import {
	afterEach,
	beforeEach,
	describe,
	expect,
	jest,
	setSystemTime,
	test,
} from "bun:test";
import type { Terminal as XTerm } from "@xterm/xterm";
import { connect, createTransport } from "./terminal-ws-transport";

type Listener = (event: {
	data?: unknown;
	code?: number;
	reason?: string;
}) => void;

class MockWebSocket {
	static readonly CONNECTING = 0;
	static readonly OPEN = 1;
	static readonly CLOSING = 2;
	static readonly CLOSED = 3;

	static instances: MockWebSocket[] = [];

	readonly url: string;
	readyState = MockWebSocket.CONNECTING;
	binaryType: BinaryType = "blob";
	sent: string[] = [];
	private readonly listeners = new Map<string, Set<Listener>>();

	constructor(url: string) {
		this.url = url;
		MockWebSocket.instances.push(this);
	}

	addEventListener(type: string, listener: Listener) {
		let listeners = this.listeners.get(type);
		if (!listeners) {
			listeners = new Set();
			this.listeners.set(type, listeners);
		}
		listeners.add(listener);
	}

	send(data: string) {
		this.sent.push(data);
	}

	close(code = 1000, reason = "") {
		this.readyState = MockWebSocket.CLOSED;
		this.dispatch("close", { code, reason });
	}

	open() {
		this.readyState = MockWebSocket.OPEN;
		this.dispatch("open", {});
	}

	message(data: unknown) {
		this.dispatch("message", { data });
	}

	private dispatch(type: string, event: Parameters<Listener>[0]) {
		for (const listener of this.listeners.get(type) ?? []) {
			listener(event);
		}
	}
}

const originalWebSocket = globalThis.WebSocket;

// `window` is aliased to `globalThis` by the xterm-env-polyfill preload, and
// `globalThis.addEventListener` is absent on Linux CI runtimes, so the transport's
// `window.addEventListener` call throws there. Guarantee the methods exist.
const win = globalThis.window as unknown as Record<string, unknown> | undefined;
const originalAddEventListener = win?.addEventListener;
const originalRemoveEventListener = win?.removeEventListener;

function createMockTerminal(
	cols = 101,
	rows = 27,
): XTerm & { emitData(data: string): void } {
	let onDataListener: ((data: string) => void) | null = null;
	return {
		cols,
		rows,
		onData: (listener: (data: string) => void) => {
			onDataListener = listener;
			return { dispose() {} };
		},
		emitData(data: string) {
			onDataListener?.(data);
		},
		write() {},
		writeln() {},
	} as unknown as XTerm & { emitData(data: string): void };
}

beforeEach(() => {
	MockWebSocket.instances = [];
	globalThis.WebSocket = MockWebSocket as unknown as typeof WebSocket;
	if (win && typeof win.addEventListener !== "function") {
		win.addEventListener = () => {};
	}
	if (win && typeof win.removeEventListener !== "function") {
		win.removeEventListener = () => {};
	}
});

afterEach(() => {
	globalThis.WebSocket = originalWebSocket;
	if (win) {
		win.addEventListener = originalAddEventListener;
		win.removeEventListener = originalRemoveEventListener;
	}
	setSystemTime();
	jest.useRealTimers();
});

describe("PTY output write coalescing", () => {
	let frameCallbacks: Map<number, FrameRequestCallback>;
	let nextFrameId: number;
	const originalRaf = globalThis.requestAnimationFrame;
	const originalCancelRaf = globalThis.cancelAnimationFrame;

	function fireFrame() {
		const callbacks = [...frameCallbacks.values()];
		frameCallbacks.clear();
		for (const callback of callbacks) {
			callback(performance.now());
		}
	}

	beforeEach(() => {
		frameCallbacks = new Map();
		nextFrameId = 1;
		globalThis.requestAnimationFrame = (callback: FrameRequestCallback) => {
			const id = nextFrameId++;
			frameCallbacks.set(id, callback);
			return id;
		};
		globalThis.cancelAnimationFrame = (id: number) => {
			frameCallbacks.delete(id);
		};
	});

	afterEach(() => {
		globalThis.requestAnimationFrame = originalRaf;
		globalThis.cancelAnimationFrame = originalCancelRaf;
	});

	function connectWithRecordingTerminal() {
		const transport = createTransport();
		const terminal = createMockTerminal();
		const writes: string[] = [];
		const events: string[] = [];
		(terminal as unknown as { write: (d: Uint8Array) => void }).write = (
			data: Uint8Array,
		) => {
			const text = new TextDecoder().decode(data);
			writes.push(text);
			events.push(`write:${text}`);
		};
		(terminal as unknown as { writeln: (s: string) => void }).writeln = (
			line: string,
		) => {
			events.push(`writeln:${line}`);
		};
		connect(transport, terminal, "ws://host/terminal/t1");
		const socket = MockWebSocket.instances[0];
		if (!socket) throw new Error("expected websocket instance");
		socket.open();
		socket.message(JSON.stringify({ type: "attached", terminalId: "t1" }));
		return { transport, socket, writes, events };
	}

	function binaryFrame(text: string): ArrayBuffer {
		const bytes = new TextEncoder().encode(text);
		return bytes.buffer.slice(
			bytes.byteOffset,
			bytes.byteOffset + bytes.byteLength,
		) as ArrayBuffer;
	}

	test("coalesces binary frames into one terminal.write per frame", () => {
		const { writes, socket } = connectWithRecordingTerminal();

		socket.message(binaryFrame("chunk1"));
		socket.message(binaryFrame("chunk2"));
		socket.message(binaryFrame("chunk3"));
		expect(writes).toEqual([]);

		fireFrame();
		expect(writes).toEqual(["chunk1chunk2chunk3"]);
	});

	test("flushes pending PTY bytes before writing the exit notice", () => {
		const { events, socket } = connectWithRecordingTerminal();

		socket.message(binaryFrame("final output"));
		socket.message(JSON.stringify({ type: "exit", exitCode: 0, signal: 0 }));

		expect(events).toEqual([
			"write:final output",
			"writeln:\r\n[terminal] exited with code 0 (signal 0)",
		]);
	});

	test("does not flush pending PTY bytes for non-writing control messages", () => {
		const { writes, socket } = connectWithRecordingTerminal();

		socket.message(binaryFrame("prompt"));
		socket.message(JSON.stringify({ type: "title", title: "agent" }));
		socket.message(JSON.stringify({ type: "attached", terminalId: "t1" }));
		expect(writes).toEqual([]);

		fireFrame();
		expect(writes).toEqual(["prompt"]);
	});

	test("flushes pending PTY bytes when the socket closes", () => {
		const { writes, socket } = connectWithRecordingTerminal();

		socket.message(binaryFrame("tail"));
		socket.close(1006, "host restart");

		expect(writes).toEqual(["tail"]);
	});
});

describe("terminal-ws-transport", () => {
	test("server-sent error routes to logs, not xterm, and stops reconnect", () => {
		const transport = createTransport();
		const writelnCalls: string[] = [];
		const terminal = createMockTerminal();
		(terminal as unknown as { writeln: (s: string) => void }).writeln = (
			s: string,
		) => {
			writelnCalls.push(s);
		};

		connect(transport, terminal, "ws://host/terminal/t1");
		const socket = MockWebSocket.instances[0];
		if (!socket) throw new Error("expected websocket instance");
		socket.open();

		socket.message(
			JSON.stringify({
				type: "error",
				message:
					'Terminal session "t1" is not active; create it before connecting.',
			}),
		);

		expect(writelnCalls).toEqual([]);
		expect(transport.logs).toHaveLength(1);
		expect(transport.logs[0]?.level).toBe("error");
		expect(transport.logs[0]?.message).toContain("is not active");

		// 1011 is what host-service sends after an attach error; the close
		// handler would otherwise schedule a reconnect.
		socket.close(1011, "session not active");
		expect(transport._reconnectTimer).toBeNull();
	});

	test("waits for server attach before sending resize or input", () => {
		const transport = createTransport();
		const terminal = createMockTerminal();

		connect(transport, terminal, "ws://host/terminal/t1");

		const socket = MockWebSocket.instances[0];
		expect(socket).toBeDefined();
		if (!socket) throw new Error("expected websocket instance");
		const sentMessages = () =>
			socket.sent.map((payload) => JSON.parse(payload) as unknown);

		socket.open();
		expect(transport.connectionState).toBe("connecting");
		expect(sentMessages()).toEqual([]);

		terminal.emitData("a");
		expect(sentMessages()).toEqual([]);

		socket.message(JSON.stringify({ type: "attached", terminalId: "t1" }));
		expect(transport.connectionState).toBe("open");
		expect(sentMessages()).toEqual([{ type: "resize", cols: 101, rows: 27 }]);

		terminal.emitData("b");
		expect(sentMessages()).toEqual([
			{ type: "resize", cols: 101, rows: 27 },
			{ type: "input", data: "b" },
		]);
	});

	test("pausing the desktop cancels retry and reattaches immediately on resume without replaying input", () => {
		jest.useFakeTimers();
		const transport = createTransport();
		const terminal = createMockTerminal();
		const url = "ws://localhost/terminal/t1";
		const update = (online: boolean) =>
			connect(transport, terminal, url, online);
		const attached = JSON.stringify({ type: "attached", terminalId: "t1" });
		update(false);
		expect(MockWebSocket.instances).toHaveLength(0);
		update(true);
		const first = MockWebSocket.instances[0];
		if (!first) throw new Error("missing initial socket");
		first.open();
		first.message(attached);
		first.close(1006);
		expect(transport._reconnectTimer).not.toBeNull();
		update(false);
		expect(transport._reconnectTimer).toBeNull();
		jest.advanceTimersByTime(120_000);
		terminal.emitData("offline");
		expect(MockWebSocket.instances).toHaveLength(1);
		update(true);
		update(true);
		expect(MockWebSocket.instances).toHaveLength(2);
		const second = MockWebSocket.instances[1];
		if (!second) throw new Error("missing resumed socket");
		second.open();
		first.message(attached);
		terminal.emitData("too early");
		expect(second.sent).toEqual([]);
		second.message(attached);
		terminal.emitData("once");
		expect(second.sent.map((s) => JSON.parse(s))).toEqual([
			{ type: "resize", cols: 101, rows: 27 },
			{ type: "input", data: "once" },
		]);
		update(false);
		expect(second.readyState).toBe(MockWebSocket.CLOSED);
		expect(transport.connectionState).toBe("disconnected");
		expect(transport._reconnectTimer).toBeNull();
	});

	test("desktop status changes do not start an exited shell", () => {
		const transport = createTransport();
		const terminal = createMockTerminal();
		const url = "ws://localhost/terminal/t1";
		connect(transport, terminal, url, true);
		const socket = MockWebSocket.instances[0];
		if (!socket) throw new Error("missing socket");
		socket.open();
		socket.message(JSON.stringify({ type: "attached", terminalId: "t1" }));
		socket.message(JSON.stringify({ type: "exit", exitCode: 0, signal: null }));
		socket.close();
		connect(transport, terminal, url, false);
		connect(transport, terminal, url, true);
		expect(MockWebSocket.instances).toHaveLength(1);
		expect(transport._reconnectTimer).toBeNull();
	});

	test("recovers a half-open socket after the machine resumes from sleep", () => {
		jest.useFakeTimers();
		setSystemTime(new Date("2026-01-01T00:00:00Z"));

		const transport = createTransport();
		connect(transport, createMockTerminal(), "ws://host/terminal/t1");

		const socket = MockWebSocket.instances[0];
		if (!socket) throw new Error("expected websocket instance");
		socket.open();
		socket.message(JSON.stringify({ type: "attached", terminalId: "t1" }));
		expect(transport.connectionState).toBe("open");

		// Laptop sleeps: the socket dies but never observes it. readyState stays
		// OPEN and no `close` is delivered — that silent death is the bug. Two
		// minutes pass (clock jumps), then the watchdog tick runs on wake.
		setSystemTime(new Date("2026-01-01T00:02:00Z"));
		jest.advanceTimersByTime(120_000);

		// Recovery: the wall-clock-gap watchdog drops the wedged socket and dials
		// a fresh one. Without it, only the original socket would ever exist.
		expect(MockWebSocket.instances.length).toBe(2);
	});
});
