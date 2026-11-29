import { randomUUID } from "node:crypto";
import {
	type ClaudeModelChoice,
	parseClaudeModels,
} from "shared/claude-session/models";

/** One local protocol handshake per process, with no prompt or extra CLI. */
export class ClaudeModelCatalog {
	private readonly requestId = randomUUID();
	private result?: Promise<ClaudeModelChoice[]>;
	private settle?: (models: ClaudeModelChoice[]) => void;
	private timer?: ReturnType<typeof setTimeout>;
	private closed = false;
	reportsSignedOut = false;

	constructor(
		private readonly write: (payload: unknown) => void,
		private readonly timeoutMs = 8_000,
	) {}

	read(): Promise<ClaudeModelChoice[]> {
		if (this.closed) return Promise.resolve([]);
		if (this.result) return this.result;
		this.result = new Promise((resolve) => {
			this.settle = resolve;
		});
		this.timer = setTimeout(() => this.finish([]), this.timeoutMs);
		try {
			this.write({
				type: "control_request",
				request_id: this.requestId,
				request: { subtype: "initialize" },
			});
		} catch {
			this.finish([]);
		}
		return this.result;
	}

	handle(value: unknown): boolean {
		if (!value || typeof value !== "object") return false;
		const event = value as {
			type?: string;
			response?: {
				request_id?: string;
				subtype?: string;
				response?: {
					models?: unknown;
					account?: {
						apiProvider?: string;
						tokenSource?: string;
						apiKeySource?: string;
					};
				};
			};
		};
		if (
			event.type !== "control_response" ||
			event.response?.request_id !== this.requestId
		)
			return false;
		const info =
			event.response.subtype === "success"
				? event.response.response
				: undefined;
		const account = info?.account;
		this.reportsSignedOut =
			account?.apiProvider === "firstParty" &&
			account.tokenSource === "none" &&
			(!account.apiKeySource || account.apiKeySource === "none");
		this.finish(parseClaudeModels(info?.models));
		return true;
	}

	private finish(models: ClaudeModelChoice[]) {
		clearTimeout(this.timer);
		this.settle?.(models);
		this.settle = undefined;
	}

	dispose() {
		this.closed = true;
		this.finish([]);
	}
}
