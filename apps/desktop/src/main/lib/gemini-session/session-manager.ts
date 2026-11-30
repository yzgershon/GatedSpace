/**
 * Native Gemini CLI sessions over the Agent Client Protocol.
 *
 * One `agy acp` process per session, keyed like the Claude and Codex
 * managers by the pane id. The process keeps the conversation on disk under
 * its own session id, so a pane restored later reopens it with
 * `session/load`; this manager only mirrors what the process reports.
 *
 * Permission boundaries stay where the CLI puts them. The approval mode is
 * whatever the user's Gemini settings choose and is never changed here, and a
 * `session/request_permission` is held until a person picks one of the
 * options the CLI offered. Nothing answers it automatically.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { GEMINI_GOOGLE_AUTH } from "@superset/shared/gemini-terminal";
import type {
	GeminiImage,
	GeminiItem,
	GeminiPermissionRequest,
	GeminiSessionSnapshot,
	GeminiSessionStatus,
	GeminiTurn,
} from "../../../shared/gemini-session";
import { SUPERSET_HOME_DIR } from "../app-environment";
import { sessionEvents } from "../notifications/session-events";
import { AcpConnection, AcpError, type JsonRpcId } from "./acp-connection";
import { personalModelControls } from "./config-options";
import { type GeminiLaunch, resolveGemini } from "./resolve-gemini";

/** The slice of a child process the manager uses, so tests can fake it. */
export interface GeminiChild {
	stdin: {
		write(chunk: string): unknown;
		end(): unknown;
		on?(event: "error", listener: (error: Error) => void): unknown;
	} | null;
	stdout: NodeJS.EventEmitter | null;
	stderr: NodeJS.EventEmitter | null;
	on(event: "exit", listener: (code: number | null) => void): unknown;
	on(event: "error", listener: (error: Error) => void): unknown;
	kill(): unknown;
}

export interface GeminiStartOptions {
	key: string;
	cwd: string;
	workspaceId?: string;
	title?: string;
	/** Reopen this ACP session id instead of starting a new conversation. */
	resumeSessionId?: string;
}

interface Live {
	snapshot: GeminiSessionSnapshot;
	child?: GeminiChild;
	acp?: AcpConnection;
	/** Turn the agent is working on; its updates attach to it. */
	turnId?: string;
	permissions: Array<GeminiPermissionRequest & { rpcId: JsonRpcId }>;
	stderr: string[];
	ready?: Promise<void>;
	closing?: boolean;
	/** Reopened with its transcript still in memory: ignore the replayed copy. */
	skipReplay?: boolean;
	configBusy?: boolean;
	modes: Array<{ id: string; name: string }>;
}

interface Deps {
	remembered: () => boolean;
	remember: () => void;
	resolve: () => GeminiLaunch | null;
	spawn: (launch: GeminiLaunch, cwd: string) => GeminiChild;
	events: Pick<
		typeof sessionEvents,
		"open" | "bind" | "work" | "finish" | "status" | "close"
	>;
}

/** Environment a terminal agent gets from GatedSpace; a native session must not report through those hooks. */
const TERMINAL_ONLY_ENV = [
	"ELECTRON_RUN_AS_NODE",
	"GEMINI_API_KEY",
	"GOOGLE_API_KEY",
	"GOOGLE_GENAI_USE_VERTEXAI",
	"AGY_ADC_AUTH",
	"GOOGLE_GEMINI_BASE_URL",
	"GOOGLE_APPLICATION_CREDENTIALS",
	"GOOGLE_CLOUD_PROJECT",
	"GOOGLE_CLOUD_LOCATION",
	"SUPERSET_PANE_ID",
	"SUPERSET_TAB_ID",
	"SUPERSET_TERMINAL_ID",
	"SUPERSET_HOST_AGENT_HOOK_URL",
];

function spawnGemini(launch: GeminiLaunch, cwd: string): GeminiChild {
	const env: NodeJS.ProcessEnv = { ...process.env };
	for (const name of Object.keys(env)) {
		if (TERMINAL_ONLY_ENV.includes(name.toUpperCase())) delete env[name];
	}

	return spawn(launch.command, launch.args, {
		cwd,
		env,
		stdio: ["pipe", "pipe", "pipe"],
		windowsHide: true,
	}) as ChildProcess;
}

const googleConsent = join(SUPERSET_HOME_DIR, "gemini-google-signin");
const defaults: Deps = {
	remembered: () => existsSync(googleConsent),
	remember: () => {
		mkdirSync(SUPERSET_HOME_DIR, { recursive: true });
		writeFileSync(googleConsent, "oauth-personal\n", { mode: 0o600 });
	},
	resolve: () => resolveGemini(),
	spawn: spawnGemini,
	events: sessionEvents,
};

const MAX_ITEMS = 2000;

type Update = {
	sessionUpdate?: string;
	content?: { type?: string; text?: string };
	toolCallId?: string;
	title?: string;
	status?: string;
	kind?: string;
	currentModeId?: string;
	configOptions?: Parameters<typeof personalModelControls>[0];
};

export class GeminiSessionManager extends EventEmitter {
	private readonly sessions = new Map<string, Live>();
	private readonly deps: Deps;
	private seq = 0;

	constructor(deps: Partial<Deps> = {}) {
		super();
		this.deps = { ...defaults, ...deps };
	}

	/** Start or reopen the session for `key`. A live session is left as it is. */
	async start(options: GeminiStartOptions): Promise<GeminiSessionSnapshot> {
		const existing = this.sessions.get(options.key);
		if (existing && existing.snapshot.status !== "offline") {
			await existing.ready;
			return this.copy(existing);
		}
		const resume =
			options.resumeSessionId ?? existing?.snapshot.sessionId ?? undefined;
		if (resume) {
			const holder = [...this.sessions.values()].find(
				(s) =>
					s.snapshot.key !== options.key &&
					s.snapshot.sessionId === resume &&
					s.snapshot.status !== "offline",
			);
			if (holder)
				throw new Error(
					"This Gemini conversation is already open in another pane. Close that pane first.",
				);
		}
		const live: Live = {
			snapshot: {
				key: options.key,
				sessionId: resume ?? null,
				cwd: options.cwd,
				workspaceId: options.workspaceId,
				title: options.title || existing?.snapshot.title || "Gemini",
				status: "starting",
				items: existing?.snapshot.items ?? [],
				turns: existing?.snapshot.turns ?? [],
			},
			permissions: [],
			stderr: [],
			modes: [],
			skipReplay: Boolean(resume && existing?.snapshot.items.length),
		};
		this.sessions.set(options.key, live);
		this.deps.events.open(options.key, "gemini", options.workspaceId);
		live.ready = this.boot(live, resume);
		this.changed(live);
		await live.ready;
		return this.copy(live);
	}

	get(key: string): GeminiSessionSnapshot | undefined {
		const live = this.sessions.get(key);
		return live ? this.copy(live) : undefined;
	}
	list(): GeminiSessionSnapshot[] {
		return [...this.sessions.values()].map((s) => this.copy(s));
	}

	/** Start a turn. Returns once the prompt is written; the reply streams in. */
	send(key: string, text: string, images: GeminiImage[] = []): string {
		const live = this.sessions.get(key);
		if (!live?.acp || !live.snapshot.sessionId)
			throw new Error("Gemini is not connected.");
		if (live.snapshot.status !== "idle" || live.configBusy)
			throw new Error("Gemini is still working on the previous message.");
		if (!text.trim() && !images.length)
			throw new Error("Write a message first.");
		if (images.length && !live.snapshot.supportsImages)
			throw new Error("This Gemini connection does not accept images.");
		const turnId = randomUUID();
		const turn: GeminiTurn = {
			id: turnId,
			startedAt: Date.now(),
			status: "running",
		};
		live.turnId = turnId;
		live.snapshot.turns.push(turn);
		this.push(live, {
			kind: "user",
			id: this.id(),
			text,
			turnId,
			at: turn.startedAt,
			...(images.length
				? {
						images: images.map((image) => ({
							name: image.name,
							source: image.thumbnail,
						})),
					}
				: {}),
		});
		live.snapshot.status = "working";
		live.snapshot.error = undefined;
		this.deps.events.work(key, turnId);
		this.changed(live);
		live.acp
			.request<{ stopReason?: string }>("session/prompt", {
				sessionId: live.snapshot.sessionId,
				prompt: [
					...(text ? [{ type: "text", text }] : []),
					...images.map((image) => ({
						type: "image",
						mimeType: image.mediaType,
						data: image.data,
					})),
				],
			})
			.then(
				(result) => {
					turn.stopReason = result?.stopReason ?? "end_turn";
					turn.status =
						turn.stopReason === "cancelled" ? "cancelled" : "completed";
					if (turn.stopReason !== "end_turn" && turn.status === "completed")
						this.notice(live, `Gemini stopped: ${turn.stopReason}.`, "info");
				},
				(error: Error) => {
					turn.status = "failed";
					turn.error = error.message;
					// An exit already explained itself.
					if (live.snapshot.status !== "offline")
						this.notice(live, error.message, "error");
				},
			)
			.finally(() => this.settle(live, turn));
		return turnId;
	}

	/** Ask the agent to stop. Pending permission requests are answered cancelled, as ACP requires. */
	interrupt(key: string) {
		const live = this.sessions.get(key);
		if (!live?.acp || !live.snapshot.sessionId || !live.turnId) return;
		for (const p of live.permissions.splice(0))
			live.acp.respond(p.rpcId, { outcome: { outcome: "cancelled" } });
		live.snapshot.permission = undefined;
		live.acp.notify("session/cancel", { sessionId: live.snapshot.sessionId });
		if (live.snapshot.status === "attention") this.working(live);
		this.changed(live);
	}

	/** A person's answer to a permission request: one of the offered options, or null to decline. */
	respondPermission(key: string, requestId: string, optionId: string | null) {
		const live = this.sessions.get(key);
		const index = live?.permissions.findIndex((p) => p.id === requestId) ?? -1;
		if (!live?.acp || index < 0)
			throw new Error("That permission request is no longer open.");
		const request = live.permissions[index];
		if (
			optionId !== null &&
			!request.options.some((o) => o.optionId === optionId)
		)
			throw new Error("Choose one of the options Gemini offered.");
		live.permissions.splice(index, 1);
		live.acp.respond(request.rpcId, {
			outcome:
				optionId === null
					? { outcome: "cancelled" }
					: { outcome: "selected", optionId },
		});
		live.snapshot.permission = live.permissions[0];
		if (!live.snapshot.permission) this.working(live);
		this.changed(live);
	}

	/** Stop the process. The transcript stays until the pane is gone for good. */
	close(key: string, forget = false) {
		const live = this.sessions.get(key);
		if (!live) return;
		live.closing = true;
		this.stop(live);
		if (forget) {
			this.sessions.delete(key);
			this.deps.events.close(key);
			this.changed(live);
		}
	}

	disposeAll() {
		for (const key of [...this.sessions.keys()]) this.close(key, true);
		this.removeAllListeners();
	}

	private async boot(live: Live, resume: string | undefined) {
		const launch = this.deps.resolve();
		if (!launch) {
			live.snapshot.setup = "install";
			this.offline(
				live,
				"Install Google Antigravity CLI to connect Gemini to this workspace.",
			);
			return;
		}
		let child: GeminiChild;
		try {
			child = this.deps.spawn(launch, live.snapshot.cwd);
		} catch (error) {
			this.offline(live, `Gemini could not start: ${(error as Error).message}`);
			return;
		}
		live.child = child;
		// A write after the process died surfaces here; unhandled, it would take down the main process.
		child.stdin?.on?.("error", () => {});
		const acp = new AcpConnection(
			(line) => {
				child.stdin?.write(line);
			},
			{
				notification: (method, params) =>
					this.onNotification(live, method, params),
				request: (id, method, params) =>
					this.onRequest(live, id, method, params),
			},
		);
		live.acp = acp;
		const decoder = new StringDecoder("utf8");
		child.stdout?.on("data", (chunk: Buffer | string) =>
			acp.receive(typeof chunk === "string" ? chunk : decoder.write(chunk)),
		);
		child.stdout?.on("end", () => {
			acp.receive(decoder.end());
			acp.end();
		});
		child.stderr?.on("data", (chunk: Buffer | string) => {
			live.stderr.push(...String(chunk).split(/\r?\n/).filter(Boolean));
			live.stderr.splice(0, Math.max(0, live.stderr.length - 20));
		});
		child.on("error", (error) => this.exited(live, child, error.message));
		child.on("exit", (code) =>
			this.exited(
				live,
				child,
				`Gemini exited${code === null ? "" : ` with code ${code}`}.`,
			),
		);
		try {
			const init = await acp.request<{
				authMethods?: Array<{ id: string }>;
				agentCapabilities?: { promptCapabilities?: { image?: boolean } };
			}>("initialize", {
				protocolVersion: 1,
				clientInfo: { name: "GatedSpace", version: "1" },
				clientCapabilities: {
					fs: { readTextFile: false, writeTextFile: false },
				},
			});
			if (live.child !== child) return;
			live.snapshot.supportsImages =
				init.agentCapabilities?.promptCapabilities?.image === true;
			if (!init.authMethods?.some((method) => method.id === GEMINI_GOOGLE_AUTH))
				throw new Error(
					"Update Google Antigravity CLI to use Google account sign-in.",
				);
			live.snapshot.status = "auth-required";
			if (this.deps.remembered()) await this.openPersonal(live, resume);
			else this.changed(live);
		} catch (error) {
			if (live.child !== child) return;
			this.stop(live);
			this.offline(live, (error as Error).message);
		}
	}

	async signIn(key: string) {
		const live = this.sessions.get(key);
		if (!live || live.snapshot.status !== "auth-required" || !live.acp)
			throw new Error("Open Gemini before connecting a Google account.");
		await this.openPersonal(live, live.snapshot.sessionId ?? undefined);
	}

	private async openPersonal(live: Live, resume?: string) {
		const acp = live.acp;
		if (!acp) return;
		live.snapshot.status = "signing-in";
		live.snapshot.error = undefined;
		this.changed(live);
		try {
			// Select the Google-account method on every process, including cached sign-ins.
			await acp.request("authenticate", { methodId: GEMINI_GOOGLE_AUTH });
		} catch (error) {
			if (live.acp !== acp) return;
			live.snapshot.status = "auth-required";
			live.snapshot.error = (error as Error).message;
			this.changed(live);
			return;
		}
		if (live.acp !== acp) return;
		try {
			this.deps.remember();
		} catch {
			/* Sign-in works even with a read-only app profile. */
		}
		try {
			const opened = await acp.request<{
				sessionId?: string;
				modes?: {
					currentModeId?: string;
					availableModes?: Array<{ id: string; name: string }>;
				};
				models?: { currentModelId?: string };
				configOptions?: Parameters<typeof personalModelControls>[0];
			}>(resume ? "session/load" : "session/new", {
				...(resume ? { sessionId: resume } : {}),
				cwd: live.snapshot.cwd,
				mcpServers: [],
			});
			if (live.acp !== acp) return;
			const sessionId = resume ?? opened?.sessionId;
			if (!sessionId) throw new Error("Gemini did not open a session.");
			live.snapshot.sessionId = sessionId;
			live.modes = opened?.modes?.availableModes ?? [];
			this.setMode(live, opened?.modes?.currentModeId);
			live.snapshot.model = opened?.models?.currentModelId;
			this.setControls(live, opened?.configOptions);
			live.snapshot.status = "idle";
			this.deps.events.bind(live.snapshot.key, sessionId, live.snapshot.title);
			this.changed(live);
		} catch (error) {
			if (live.acp !== acp) return;
			if (error instanceof AcpError && error.code === -32000) {
				live.snapshot.status = "auth-required";
				live.snapshot.error = "Sign in with Google to open this conversation.";
				this.changed(live);
				return;
			}
			this.stop(live);
			this.offline(live, (error as Error).message);
		}
	}

	async setOption(key: string, configId: string, value: string) {
		const live = this.sessions.get(key);
		const acp = live?.acp;
		if (!acp || !live || live.snapshot.status !== "idle" || live.configBusy)
			throw new Error("Wait for Gemini to finish before changing settings.");
		const option = live.snapshot.controls?.find(
			(option) => option.id === configId,
		);
		if (!option?.options.some((item) => item.value === value))
			throw new Error("Choose a setting offered by your Google account.");
		live.configBusy = true;
		try {
			const result = await acp.request<{
				configOptions: Parameters<typeof personalModelControls>[0];
			}>("session/set_config_option", {
				sessionId: live.snapshot.sessionId,
				configId,
				value,
			});
			if (live.acp === acp) {
				this.setControls(live, result.configOptions);
				this.changed(live);
			}
		} finally {
			live.configBusy = false;
		}
	}

	private onNotification(live: Live, method: string, params: unknown) {
		if (method !== "session/update") return;
		const p = params as { sessionId?: string; update?: Update } | undefined;
		const update = p?.update;
		if (
			!update ||
			(live.snapshot.sessionId &&
				p?.sessionId &&
				p.sessionId !== live.snapshot.sessionId)
		)
			return;
		const turnId = live.turnId;
		if (
			!turnId &&
			live.skipReplay &&
			![
				"current_mode_update",
				"config_option_update",
				"session_info_update",
			].includes(update.sessionUpdate ?? "")
		)
			return;
		const text =
			update.content?.type === "text" ? (update.content.text ?? "") : "";
		switch (update.sessionUpdate) {
			case "agent_message_chunk":
				this.append(live, "assistant", text, turnId);
				break;
			case "agent_thought_chunk":
				this.append(live, "thought", text, turnId);
				break;
			// Only replayed history carries the user's side; a live turn already recorded it.
			case "user_message_chunk":
				if (!turnId) {
					if (update.content?.type === "image") {
						const last = live.snapshot.items.at(-1);
						const image = { name: "Attached image" };
						if (last?.kind === "user")
							last.images = [...(last.images ?? []), image];
						else
							this.push(live, {
								kind: "user",
								id: this.id(),
								text: "",
								images: [image],
							});
					} else this.append(live, "user", text, undefined);
				}
				break;
			case "tool_call":
			case "tool_call_update": {
				if (!update.toolCallId) break;
				const found = live.snapshot.items.find(
					(i) => i.kind === "tool" && i.id === `tool-${update.toolCallId}`,
				);
				if (found?.kind === "tool") {
					if (update.title) found.title = update.title;
					if (update.status) found.status = update.status;
					if (update.kind) found.toolKind = update.kind;
				} else
					this.push(live, {
						kind: "tool",
						id: `tool-${update.toolCallId}`,
						title: update.title || "Tool",
						status: update.status || "pending",
						toolKind: update.kind,
						turnId,
					});
				break;
			}
			case "config_option_update":
				this.setControls(live, update.configOptions);
				break;
			case "session_info_update":
				if (update.title?.trim()) live.snapshot.title = update.title.trim();
				break;
			case "current_mode_update":
				this.setMode(live, update.currentModeId);
				break;
			default:
				return;
		}
		this.changed(live);
	}

	private onRequest(
		live: Live,
		id: JsonRpcId,
		method: string,
		params: unknown,
	) {
		if (method !== "session/request_permission") {
			// No file system or terminal capability was offered, so nothing else is expected.
			live.acp?.respondError(
				id,
				-32601,
				`${method} is not supported by GatedSpace.`,
			);
			return;
		}
		const p = params as {
			toolCall?: {
				title?: string;
				kind?: string;
				content?: Array<{
					type?: string;
					path?: string;
					content?: { type?: string; text?: string };
				}>;
				locations?: Array<{ path?: string }>;
			};
			options?: Array<{ optionId?: string; name?: string; kind?: string }>;
		};
		const options = (p?.options ?? []).flatMap((o) =>
			o.optionId
				? [
						{
							optionId: o.optionId,
							name: o.name || o.optionId,
							kind: o.kind || "",
						},
					]
				: [],
		);
		const content = p?.toolCall?.content ?? [];
		const detail =
			content.find((c) => c.type === "diff")?.path ??
			content.find((c) => c.content?.type === "text")?.content?.text ??
			p?.toolCall?.locations?.[0]?.path;
		live.permissions.push({
			rpcId: id,
			id: String(id),
			title: p?.toolCall?.title || "Gemini wants to use a tool",
			toolKind: p?.toolCall?.kind,
			detail,
			options,
		});
		live.snapshot.permission ??= live.permissions[0];
		live.snapshot.status = "attention";
		this.deps.events.status(live.snapshot.key, "attention");
		this.changed(live);
	}

	private settle(live: Live, turn: GeminiTurn) {
		if (this.sessions.get(live.snapshot.key) !== live) return;
		if (live.turnId === turn.id) live.turnId = undefined;
		for (const p of live.permissions.splice(0))
			live.acp?.respond(p.rpcId, { outcome: { outcome: "cancelled" } });
		live.snapshot.permission = undefined;
		if (live.snapshot.status !== "offline") live.snapshot.status = "idle";
		this.deps.events.finish(
			live.snapshot.key,
			turn.id,
			turn.status === "completed" && turn.stopReason === "end_turn",
		);
		this.changed(live);
	}

	private setControls(
		live: Live,
		options: Parameters<typeof personalModelControls>[0],
	) {
		live.snapshot.controls = personalModelControls(options);
		const model = live.snapshot.controls.find(
			(control) => control.kind === "model",
		);
		if (model) live.snapshot.model = model.currentValue;
	}

	private setMode(live: Live, id: string | undefined) {
		if (!id) return;
		live.snapshot.mode = {
			id,
			name: live.modes.find((m) => m.id === id)?.name ?? id,
		};
	}

	private working(live: Live) {
		if (live.snapshot.status === "offline") return;
		live.snapshot.status = live.turnId ? "working" : "idle";
		this.deps.events.status(
			live.snapshot.key,
			live.turnId ? "working" : "idle",
		);
	}

	private exited(live: Live, child: GeminiChild, reason: string) {
		if (live.child !== child) return;
		const expected = live.closing;
		live.child = undefined;
		live.acp?.close(new Error(reason));
		live.acp = undefined;
		live.permissions = [];
		live.snapshot.permission = undefined;
		const detail = expected ? undefined : live.stderr.at(-1);
		this.offline(
			live,
			expected ? undefined : `${reason}${detail ? ` ${detail}` : ""}`,
		);
	}

	private stop(live: Live) {
		const child = live.child;
		live.child = undefined;
		live.acp?.close(new Error("Gemini session closed."));
		live.acp = undefined;
		live.permissions = [];
		live.snapshot.permission = undefined;
		if (child) {
			child.stdin?.end();
			child.kill();
		}
		this.offline(live, undefined);
	}

	private offline(live: Live, error: string | undefined) {
		const was: GeminiSessionStatus = live.snapshot.status;
		live.snapshot.status = "offline";
		if (error) {
			live.snapshot.error = error;
			this.notice(live, error, "error");
		}
		if (was !== "offline")
			this.deps.events.status(live.snapshot.key, error ? "error" : "idle");
		this.changed(live);
	}

	private notice(live: Live, text: string, tone: "info" | "error") {
		this.push(live, { kind: "notice", id: this.id(), text, tone });
	}
	private append(
		live: Live,
		kind: "assistant" | "thought" | "user",
		text: string,
		turnId: string | undefined,
	) {
		if (!text) return;
		const last = live.snapshot.items.at(-1);
		if (last && last.kind === kind && last.turnId === turnId) {
			last.text += text;
			return;
		}
		this.push(live, {
			kind,
			id: this.id(),
			text,
			turnId,
			...(turnId && kind === "assistant" ? { at: Date.now() } : {}),
		});
	}
	private push(live: Live, item: GeminiItem) {
		live.snapshot.items.push(item);
		if (live.snapshot.items.length > MAX_ITEMS)
			live.snapshot.items.splice(0, live.snapshot.items.length - MAX_ITEMS);
	}
	private id() {
		return `g-${++this.seq}`;
	}
	private copy(live: Live): GeminiSessionSnapshot {
		const s = live.snapshot;
		return {
			...s,
			items: s.items.map((i) => ({ ...i })),
			turns: s.turns.map((t) => ({ ...t })),
			...(s.permission
				? {
						permission: {
							id: s.permission.id,
							title: s.permission.title,
							toolKind: s.permission.toolKind,
							detail: s.permission.detail,
							options: s.permission.options.map((o) => ({ ...o })),
						},
					}
				: {}),
		};
	}
	private changed(live: Live) {
		this.emit("change", live.snapshot.key);
		this.emit(`change:${live.snapshot.key}`);
	}
}

export const geminiSessionManager = new GeminiSessionManager();
