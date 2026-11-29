/**
 * JSON-RPC 2.0 over newline-delimited JSON, as the Agent Client Protocol uses
 * on a child's stdio. Both sides send requests: we call `session/prompt`, the
 * agent calls `session/request_permission`. Pure, so it tests without a
 * process: feed `receive` with stdout chunks, collect `write` lines.
 */
import { NdjsonLineBuffer } from "../claude-session/ndjson-line-buffer";

export type JsonRpcId = string | number;

export interface AcpHandlers {
	notification: (method: string, params: unknown) => void;
	/** Agent-to-client request. Answer later with `respond`/`respondError`. */
	request: (id: JsonRpcId, method: string, params: unknown) => void;
	/** A line that was not JSON-RPC. Kept for diagnostics only. */
	garbage?: (line: string) => void;
}

export class AcpError extends Error {
	constructor(
		message: string,
		readonly code?: number,
		readonly data?: unknown,
	) {
		super(message);
	}
}

export class AcpConnection {
	private readonly lines = new NdjsonLineBuffer();
	private readonly pending = new Map<
		JsonRpcId,
		{ resolve: (value: unknown) => void; reject: (error: Error) => void }
	>();
	private next = 1;
	private closed?: Error;

	constructor(
		private readonly write: (line: string) => void,
		private readonly handlers: AcpHandlers,
	) {}

	receive(chunk: string) {
		for (const line of this.lines.push(chunk)) this.line(line);
	}
	end() {
		for (const line of this.lines.flush()) this.line(line);
	}

	request<T = unknown>(method: string, params: unknown): Promise<T> {
		if (this.closed) return Promise.reject(this.closed);
		const id = this.next++;
		return new Promise<T>((resolve, reject) => {
			this.pending.set(id, {
				resolve: resolve as (value: unknown) => void,
				reject,
			});
			this.send({ jsonrpc: "2.0", id, method, params });
		});
	}
	notify(method: string, params: unknown) {
		if (!this.closed) this.send({ jsonrpc: "2.0", method, params });
	}
	respond(id: JsonRpcId, result: unknown) {
		if (!this.closed) this.send({ jsonrpc: "2.0", id, result });
	}
	respondError(id: JsonRpcId, code: number, message: string) {
		if (!this.closed)
			this.send({ jsonrpc: "2.0", id, error: { code, message } });
	}
	/** Reject everything outstanding; later calls fail immediately. */
	close(error: Error) {
		this.closed ??= error;
		for (const { reject } of this.pending.values()) reject(error);
		this.pending.clear();
	}

	private send(message: object) {
		this.write(`${JSON.stringify(message)}\n`);
	}
	private line(raw: string) {
		const line = raw.trim();
		if (!line) return;
		let message: {
			id?: JsonRpcId;
			method?: string;
			params?: unknown;
			result?: unknown;
			error?: { code?: number; message?: string; data?: unknown };
		};
		try {
			message = JSON.parse(line);
		} catch {
			this.handlers.garbage?.(line);
			return;
		}
		if (!message || typeof message !== "object") return;
		if (typeof message.method === "string") {
			if (message.id === undefined || message.id === null)
				this.handlers.notification(message.method, message.params);
			else this.handlers.request(message.id, message.method, message.params);
			return;
		}
		if (message.id === undefined || message.id === null) return;
		const waiter = this.pending.get(message.id);
		if (!waiter) return;
		this.pending.delete(message.id);
		if (message.error)
			waiter.reject(
				new AcpError(
					message.error.message || "Gemini returned an error.",
					message.error.code,
					message.error.data,
				),
			);
		else waiter.resolve(message.result);
	}
}
