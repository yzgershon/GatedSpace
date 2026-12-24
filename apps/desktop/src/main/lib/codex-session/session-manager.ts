import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { open } from "node:fs/promises";
import { basename, extname } from "node:path";
import { COMPUTER_ENABLED_MESSAGE } from "shared/computer-use";
import { chatImageUrlSchema, MAX_CHAT_IMAGES } from "shared/image-attachments";
import { z } from "zod";
import {
	mentionedSkills,
	normalizeCodexLimits,
	normalizeCodexSkills,
	resolveCodexEffort,
} from "../../../shared/codex-session/controls";
import { questionChoices } from "../../../shared/codex-session/question-choices";
import {
	dismissedQuestions,
	formatQuestionReply,
} from "../../../shared/codex-session/question-reply";
import {
	type CodexItem,
	type CodexModel,
	type CodexPermission,
	type CodexSessionState,
	finiteNumber,
	isCodexUserQuestion,
	list,
	normalizeCodexItem,
	record,
	text,
} from "../../../shared/codex-session/types";
import {
	codexQuotaReset,
	isCodexUsageLimit,
} from "../../../shared/codex-session/usage-limit";
import { USAGE_CONTINUE_MESSAGE } from "../../../shared/usage-recovery";
import {
	type CodexProfile,
	type CodexProfiles,
	codexProfileLabel,
	codexProfiles,
} from "../agent-accounts/codex-profiles";
import { accountCodexTransport } from "../agent-accounts/service";
import {
	agentBrowserService,
	browserInstructions,
} from "../browser/agent-browser-service";
import { computerUseService } from "../computer-use/service";
import { computerUseInstructions } from "../computer-use/tools";
import { assertCanWrite } from "../linked-devices/continuation/write-guard";
import { sessionEvents } from "../notifications/session-events";
import { sessionNames, sessionNamingInstructions } from "../session-names";
import type { SessionNameStore } from "../session-names/store";
import { UsageRecovery } from "../usage-recovery/usage-recovery";
import { resolveCodexProject } from "./projects";
import type { AsyncQuestionInput } from "./questions";
import { CodexRpcError, CodexTransport } from "./transport";

export interface StartCodexSession {
	skipAutoTitle?: boolean;
	workspaceId?: string;
	key: string;
	cwd: string;
	model?: string;
	effort?: string;
	resumeSessionId?: string;
	forkSession?: boolean;
	accountId?: string;
}

const STOPPED_NOTICE = "Stopped. You can continue below.";

export class CodexSessionManager extends EventEmitter {
	readonly usageRecovery = new UsageRecovery({
		changed: (key, recovery) => {
			const state = this.get(key);
			if (!state) return;
			state.usageRecovery = recovery ?? undefined;
			state.usageLimit = recovery
				? { id: recovery.id, accountId: state.accountId ?? "default" }
				: undefined;
			sessionEvents.usageBlocked(key, Boolean(recovery));
			this.publish(state);
		},
		resume: async (key, message = USAGE_CONTINUE_MESSAGE) => {
			let state = this.require(key);
			if (state.approvals.length)
				throw new Error(
					"Answer or dismiss the pending question before continuing.",
				);
			if (state.status === "error") {
				if (!state.threadId)
					throw new Error("Reconnect this session before continuing.");
				const expectedThread = state.threadId;
				state = await this.start({
					key,
					cwd: state.cwd,
					workspaceId: state.workspaceId,
					resumeSessionId: state.threadId,
					model: state.model,
					effort: state.effort,
					accountId: state.accountId,
				});
				if (state.threadId !== expectedThread || state.approvals.length)
					throw new Error(
						"Review the reconnected conversation before continuing.",
					);
			}
			if (!this.usageRecovery.isContinuing(key))
				throw new Error("Continuation canceled.");
			await this.send({
				key,
				text: message,
				usageContinuation: true,
				model: state.model,
				effort: state.effort,
				permission: state.permission ?? "default",
				fast: state.fast,
				plan: state.plan,
			});
		},
		reset: async (key) => {
			const state = this.require(key);
			return codexQuotaReset(
				await this.forAccount(state.accountId ?? "default").request(
					"account/rateLimits/read",
				),
				state.model,
			);
		},
	});
	private connections = new Map<string, CodexTransport>();
	private sessions = new Map<string, CodexSessionState>();
	private starts = new Map<string, Promise<CodexSessionState>>();
	private turnStarts = new Map<string, Promise<unknown>>();
	private claims = new Map<string, string>();
	private requests = new Map<
		string,
		{
			id: string | number;
			key: string;
			method: string;
			elicitation?: Record<string, unknown>;
		}
	>();
	private timers = new Map<string, ReturnType<typeof setTimeout>>();
	private answering = new Set<string>();
	private recoveredQuestions = new Set<string>();
	private mirroredNames = new Map<string, string>();
	private readonly refreshNames = () => {
		for (const [key, value] of Object.entries(this.names.read().names)) {
			if (!key.startsWith("codex:") || key.startsWith("codex:pending:"))
				continue;
			if (this.mirroredNames.get(key) === value.title) continue;
			this.mirroredNames.set(key, value.title);
			void this.connection(key.slice(6))
				.request("thread/name/set", {
					threadId: key.slice(6),
					name: value.title,
				})
				.catch(() => {});
		}
		for (const state of this.sessions.values()) {
			const title = this.names.get({
				provider: "codex",
				id: state.threadId ?? undefined,
				key: state.key,
			});
			if (title && title !== state.title) this.publish(state);
		}
	};
	constructor(
		readonly transport = new CodexTransport(),
		private readonly names: SessionNameStore = sessionNames,
		private readonly profiles?: Pick<CodexProfiles, "resolve" | "bind" | "get">,
		private readonly connectAccount = accountCodexTransport,
	) {
		super();
		this.mirroredNames = new Map(
			Object.entries(names.read().names).map(([key, value]) => [
				key,
				value.title,
			]),
		);
		names.on("change", this.refreshNames);
		this.attachConnection("default", transport);
	}
	private attachConnection(accountId: string, transport: CodexTransport) {
		this.connections.set(accountId, transport);
		transport.askUser = (input) => this.queueQuestion(input);
		transport.on("notification", (message) =>
			this.notification(record(message), accountId),
		);
		transport.on("request", (message) =>
			this.approval(record(message), transport, accountId),
		);
		transport.on("disconnected", (error: Error) => {
			for (const state of this.sessions.values()) {
				if ((state.accountId ?? "default") !== accountId) continue;
				computerUseService.release(`codex:${state.key}`);
				// Pending inferred replies must be recoverable after reconnect. Keep
				// answered/dismissed tokens suppressed; only release visible cards.
				for (const approval of state.approvals)
					if (approval.sourceItemId)
						this.recoveredQuestions.delete(approval.id);
				state.status = "error";
				state.error = error.message;
				state.approvals = [];
				this.finishActivity(state, "failed");
				this.publish(state);
			}
			for (const [id, pending] of this.requests)
				if ((this.get(pending.key)?.accountId ?? "default") === accountId)
					this.requests.delete(id);
		});
	}
	private connection(threadId?: string | null) {
		const live = threadId
			? [...this.sessions.values()].find((s) => s.threadId === threadId)
			: undefined;
		return this.forAccount(
			live?.accountId ??
				this.profiles?.resolve(threadId ?? undefined) ??
				"default",
		);
	}
	private forAccount(id: string) {
		let transport = this.connections.get(id);
		if (!transport) {
			transport = this.connectAccount(id);
			this.attachConnection(id, transport);
		}
		return transport;
	}
	switchAccount(key: string, accountId: string): Promise<CodexSessionState> {
		if (this.starts.has(key))
			return Promise.reject(
				new Error("Wait for the account connection to finish."),
			);
		const operation = this.moveAccount(key, accountId).finally(() => {
			if (this.starts.get(key) === operation) this.starts.delete(key);
		});
		this.starts.set(key, operation);
		return operation;
	}
	private async moveAccount(key: string, accountId: string) {
		this.profiles?.get(accountId);
		const state = this.get(key);
		if (!state?.threadId)
			throw new Error(
				"Open a Codex conversation before switching its account.",
			);
		if (
			state.status === "working" ||
			state.status === "loading" ||
			state.approvals.length ||
			this.turnStarts.has(key)
		)
			throw new Error(
				"Wait for this turn to finish or stop it before switching accounts.",
			);
		if (state.accountId === accountId) return state;
		this.usageRecovery.cancel(key);
		const original = { ...state };
		const oldTransport = this.connection(state.threadId);
		const nextTransport = this.forAccount(accountId);
		let detached = false;
		state.status = "loading";
		this.publish(state);
		try {
			await nextTransport.start();
			await oldTransport.request("thread/unsubscribe", {
				threadId: state.threadId,
			});
			detached = true;
			return await this.open({
				key,
				cwd: state.cwd,
				model: state.model,
				resumeSessionId: state.threadId,
				workspaceId: state.workspaceId,
				accountId,
			});
		} catch (error) {
			if (detached)
				await nextTransport
					.request("thread/unsubscribe", { threadId: original.threadId })
					.catch(() => {});
			this.sessions.set(key, original);
			try {
				if (detached)
					await oldTransport.request("thread/resume", {
						threadId: original.threadId,
						excludeTurns: true,
					});
			} catch {
				original.status = "error";
				original.error =
					"Could not reconnect the original account. Reopen this conversation to retry.";
			}
			this.publish(original);
			throw error;
		}
	}
	private recordFailure(state: CodexSessionState, error: unknown) {
		state.error =
			error instanceof Error
				? error.message
				: text(record(error).message) || text(error);
		if (isCodexUsageLimit(error)) {
			state.error ||= "This Codex account has reached its usage limit.";
			this.usageRecovery.block(state.key, state.error);
			void this.usageRecovery.refresh(state.key).catch(() => {});
		}
	}

	get(key: string) {
		return this.sessions.get(key);
	}

	setLinkedMode(
		key: string,
		mode: NonNullable<CodexSessionState["permission"]> | "plan",
	) {
		const state = this.require(key);
		assertCanWrite(key, "codex", state.threadId);
		if (
			state.status !== "idle" ||
			!state.threadId ||
			state.approvals.length ||
			this.turnStarts.has(key) ||
			this.usageRecovery.get(key)?.autoContinue ||
			this.usageRecovery.isContinuing(key)
		)
			throw new Error(
				"Wait for Codex to be idle and answer pending requests first.",
			);
		state.plan = mode === "plan";
		state.permission = mode === "plan" ? "default" : mode;
		state.linkedModeChange = randomUUID();
		this.publish(state);
	}

	setRecoveryPreferences(
		key: string,
		preferences?: Partial<
			Pick<
				CodexSessionState,
				"model" | "effort" | "fast" | "plan" | "permission"
			>
		>,
	) {
		const state = this.require(key);
		if (!this.usageRecovery.get(key) || this.usageRecovery.isContinuing(key))
			return;
		if (preferences?.model) state.model = preferences.model;
		if (preferences?.effort) state.effort = preferences.effort;
		if (preferences?.permission) state.permission = preferences.permission;
		if (preferences?.fast !== undefined) state.fast = preferences.fast;
		if (preferences?.plan !== undefined) state.plan = preferences.plan;
	}
	liveIds() {
		return [...this.sessions.values()].flatMap((s) =>
			s.threadId ? [s.threadId] : [],
		);
	}
	/** Shared by desktop and the paired phone; never resumes a second writer. */
	listSessions() {
		return [...this.sessions.values()];
	}
	private publish(state: CodexSessionState) {
		state.title =
			this.names.get({
				provider: "codex",
				id: state.threadId ?? undefined,
				key: state.key,
			}) ?? state.title;
		if (state.threadId)
			sessionEvents.bind(state.key, state.threadId, state.title);
		if (state.usageLimit) sessionEvents.usageBlocked(state.key, true);
		if (state.approvals.length) sessionEvents.status(state.key, "attention");
		else if (state.status === "working")
			sessionEvents.status(state.key, "working");
		// A stopped turn keeps its explanation in the transcript. The session
		// is idle and can accept permission changes or another message.
		else if (state.error && state.error !== STOPPED_NOTICE)
			sessionEvents.status(state.key, "error");
		else if (
			state.status === "idle" &&
			sessionEvents.get(state.key)?.status !== "completed"
		)
			sessionEvents.status(state.key, "idle");
		if (this.timers.has(state.key)) return;
		this.timers.set(
			state.key,
			setTimeout(() => {
				this.timers.delete(state.key);
				this.emit(state.key, state);
			}, 32),
		);
	}
	async models(transport = this.connection()): Promise<CodexModel[]> {
		const models: CodexModel[] = [];
		let cursor: string | null = null;
		do {
			const page = record(
				await transport.request("model/list", { cursor, limit: 100 }),
			);
			for (const value of list(page.data)) {
				const m = record(value);
				if (m.hidden) continue;
				models.push({
					id: text(m.model) || text(m.id),
					name: text(m.displayName),
					defaultEffort: text(m.defaultReasoningEffort),
					efforts: list(m.supportedReasoningEfforts)
						.map((e) => text(record(e).reasoningEffort))
						.filter(Boolean),
				});
			}
			cursor = text(page.nextCursor) || null;
		} while (cursor);
		return models;
	}
	modelsForSession(key?: string) {
		return this.models(
			key
				? this.forAccount(this.get(key)?.accountId ?? "default")
				: this.connection(),
		);
	}

	account(key?: string) {
		return this.accountForProfile(
			key
				? (this.get(key)?.accountId ?? "default")
				: (this.profiles?.resolve() ?? "default"),
		);
	}
	profileLabel(profile: CodexProfile) {
		return codexProfileLabel(profile, (id) => this.accountForProfile(id));
	}
	private async accountForProfile(id: string) {
		const result = record(
			await this.forAccount(id).request("account/read", {
				refreshToken: false,
			}),
		);
		const account = record(result.account);
		return {
			signedIn: Boolean(result.account),
			email: text(account.email),
			label: text(account.email) || text(account.type),
			plan: text(account.planType),
		};
	}
	async limits(model?: string, key?: string) {
		return normalizeCodexLimits(
			await (key
				? this.forAccount(this.get(key)?.accountId ?? "default")
				: this.connection()
			).request("account/rateLimits/read"),
			model,
		);
	}
	async limitsForAccount(id: string, model?: string) {
		this.profiles?.get(id);
		return normalizeCodexLimits(
			await this.forAccount(id).request("account/rateLimits/read"),
			model,
		);
	}
	async skills(cwd: string) {
		return normalizeCodexSkills(
			await this.connection().request("skills/list", { cwds: [cwd] }),
		);
	}
	async listThreads(limit: number, searchTerm?: string) {
		const rows: Record<string, unknown>[] = [];
		let cursor: string | null = null;
		do {
			const page = record(
				await this.transport.request("thread/list", {
					limit: Math.min(100, limit - rows.length),
					cursor,
					archived: false,
					sortKey: "updated_at",
					sortDirection: "desc",
					...(searchTerm ? { searchTerm } : {}),
				}),
			);
			rows.push(...list(page.data).map(record));
			cursor = text(page.nextCursor) || null;
		} while (cursor && rows.length < limit);
		return rows.map((t) => ({
			sessionId: text(t.id),
			title:
				this.names.get({ provider: "codex", id: text(t.id) }) ||
				text(t.name) ||
				text(t.preview).split("\n")[0]?.slice(0, 120) ||
				"Codex session",
			cwd: text(t.cwd) || null,
			projectDirName: basename(text(t.cwd)),
			sizeBytes: 0,
			contextTokens: null,
			lastModified: Number(t.updatedAt) * 1000,
			filePath: text(t.path),
			firstMessage: text(t.preview),
		}));
	}
	async rename(threadId: string, name: string) {
		this.names.rename({ provider: "codex", id: threadId }, name);
		for (const state of this.sessions.values())
			if (state.threadId === threadId) this.publish(state);
	}
	async readSummary(threadId: string) {
		const thread = record(
			record(
				await this.connection(threadId).request("thread/read", {
					threadId,
					includeTurns: false,
				}),
			).thread,
		);
		if (text(thread.id) !== threadId)
			throw new Error("The saved Codex session could not be found.");
		return {
			sessionId: threadId,
			title:
				this.names.get({ provider: "codex", id: threadId }) ||
				text(thread.name) ||
				text(thread.preview).split("\n")[0]?.slice(0, 120) ||
				"Codex session",
			cwd: text(thread.cwd) || null,
			lastModified: Number(thread.updatedAt) * 1000,
		};
	}
	async archive(threadId: string) {
		if (this.liveIds().includes(threadId))
			throw new Error("Close this Codex session before archiving it.");
		await this.connection(threadId).request("thread/archive", { threadId });
	}
	start(input: StartCodexSession): Promise<CodexSessionState> {
		// A pane can mount before its workspace resolves. Rebind even when the
		// underlying agent is already running; do not restart the conversation.
		if (input.workspaceId)
			agentBrowserService.register(
				`codex:${input.key}`,
				input.workspaceId,
				input.cwd,
			);
		const pending = this.starts.get(input.key);
		if (pending) return pending;
		const existing = this.get(input.key);
		if (existing && input.workspaceId) existing.workspaceId = input.workspaceId;
		if (existing && existing.status !== "error")
			return Promise.resolve(existing);
		const started = this.open(input).finally(() =>
			this.starts.delete(input.key),
		);
		this.starts.set(input.key, started);
		return started;
	}
	private async open(input: StartCodexSession): Promise<CodexSessionState> {
		sessionEvents.open(input.key, "codex", input.workspaceId);
		if (input.workspaceId)
			agentBrowserService.register(
				`codex:${input.key}`,
				input.workspaceId,
				input.cwd,
			);
		const previous = this.get(input.key);
		const id = previous?.threadId || input.resumeSessionId;
		const accountId =
			input.accountId ??
			previous?.accountId ??
			this.profiles?.resolve(id) ??
			"default";
		const transport = this.forAccount(accountId);
		const state: CodexSessionState = {
			workspaceId: input.workspaceId ?? previous?.workspaceId,
			accountId,
			usageLimit: previous?.usageLimit,
			usageRecovery: previous?.usageRecovery,
			permission: previous?.permission,
			fast: previous?.fast,
			plan: previous?.plan,
			key: input.key,
			threadId: previous?.threadId ?? null,
			cwd: input.cwd,
			title: "Codex",
			model: input.model ?? "",
			effort: input.effort || previous?.effort || "xhigh",
			status: "loading",
			turnId: null,
			items: previous?.items ?? [],
			approvals: [],
			error: null,
			historyCursor: null,
			diff: "",
			contextTokens: null,
			contextWindow: null,
			turns: previous?.turns ?? [],
		};
		this.sessions.set(input.key, state);
		this.publish(state);
		try {
			if (id && !input.forkSession) {
				const owned = [...this.sessions.values()].find(
					(s) => s.key !== input.key && s.threadId === id,
				);
				if (owned || (this.claims.has(id) && this.claims.get(id) !== input.key))
					throw new Error(
						"This conversation is already open in GatedSpace. Return to its pane or open a fork.",
					);
				this.claims.set(id, input.key);
				const metadata = record(
					record(
						await transport
							.request("thread/read", { threadId: id })
							.catch((error) => {
								// Some app-server versions only read threads already loaded in
								// this process. Resume below loads the saved thread from disk.
								if (
									error instanceof CodexRpcError &&
									/thread not loaded/i.test(error.message)
								)
									return {};
								throw error;
							}),
					).thread,
				);
				if (record(metadata.status).type === "active")
					throw new Error(
						"This Codex conversation is still working in another client. Wait for it to finish or open a fork.",
					);
			}
			const models = await this.models(transport);
			const defaultModel =
				models.find((m) => m.id === "gpt-6.3-astra") ??
				models.find((m) => m.id === "gpt-6-astra");
			const selected =
				input.model || previous?.model || (!id ? defaultModel?.id : undefined);
			const effort = resolveCodexEffort(
				models.find((m) => m.id === selected),
				input.effort || previous?.effort,
			);
			const projectId =
				!id || input.forkSession
					? await this.project(input.cwd, transport)
					: undefined;
			const result = record(
				await transport.request(
					id
						? input.forkSession
							? "thread/fork"
							: "thread/resume"
						: "thread/start",
					{
						developerInstructions: [
							input.skipAutoTitle
								? ""
								: sessionNamingInstructions(`codex:${input.key}`),
							computerUseInstructions(input.key),
							input.workspaceId
								? browserInstructions(`codex:${input.key}`)
								: "",
							`For user questions use the gatedspace_browser.request_user_input_async MCP tool with session=${JSON.stringify(`codex:${input.key}`)}. It displays clickable choices and an Other field while you continue independent work. The user's selection arrives as a new message automatically. Do not write questions or option lists in plain chat when this tool can present them. Native request_user_input is also supported for blocking questions. Never treat a queued question, default selection or elapsed time as an answer or permission.`,
						]
							.filter(Boolean)
							.join("\n\n"),
						config: {
							model_reasoning_effort: effort,
							"features.default_mode_request_user_input": true,
						},
						...(projectId ? { projectId } : {}),
						// A saved per-session choice must beat the CLI's global default on resume too.
						...(selected ? { model: selected } : {}),
						...(id ? { threadId: id, excludeTurns: true } : { cwd: input.cwd }),
					},
				),
			);
			const thread = record(result.thread);
			state.threadId = text(thread.id);
			if (!state.threadId)
				throw new Error("Codex returned no conversation ID.");
			state.cwd = text(thread.cwd) || input.cwd;
			if (id && !text(thread.projectId)) {
				const targetProject =
					projectId || (await this.project(state.cwd, transport));
				if (targetProject)
					await transport
						.request("thread/metadata/update", {
							threadId: state.threadId,
							projectId: targetProject,
						})
						.catch((error) =>
							console.warn(
								"[codex-session] Project association unavailable",
								error,
							),
						);
			}
			if (state.threadId) {
				this.names.open(
					{ provider: "codex", id: state.threadId },
					!input.skipAutoTitle && (!id || !!input.forkSession),
				);
				this.names.bind("codex", input.key, state.threadId);
			}
			state.title =
				text(thread.name) ||
				text(thread.preview).split("\n")[0]?.slice(0, 80) ||
				"Codex";
			state.model = text(result.model) || text(thread.model) || selected || "";
			state.effort = effort;
			if (id) await this.history(state, false, list(thread.turns));
			this.profiles?.bind(state.threadId, accountId);
			if (previous && previous.accountId !== accountId)
				this.usageRecovery.forget(state.key);
			state.status = "idle";
			// Only restore the last conversation message; never resurrect an older question.
			const lastMessage = state.items
				.filter((item) => item.kind !== "activity")
				.at(-1);
			if (lastMessage) this.recoverQuestion(state, lastMessage);
			this.publish(state);
			return state;
		} catch (error) {
			state.status = "error";
			this.recordFailure(state, error);
			this.publish(state);
			throw error;
		} finally {
			if (id && this.claims.get(id) === input.key) this.claims.delete(id);
		}
	}
	private async project(cwd: string, transport = this.connection()) {
		try {
			return await resolveCodexProject(
				(method, params) => transport.request(method, params),
				cwd,
			);
		} catch (error) {
			// Older CLIs do not expose projects; their sessions still remain usable.
			console.warn("[codex-session] Project lookup unavailable", error);
			return undefined;
		}
	}

	private async history(
		state: CodexSessionState,
		earlier: boolean,
		legacyTurns: unknown[] = [],
	) {
		for (const turn of legacyTurns) this.rememberTurn(state, turn);
		try {
			// The CLI caps each request at 100 items. Fetch three pages per UI
			// load so tool-heavy sessions don't require repeated button clicks.
			const entries: unknown[] = [];
			let cursor = earlier ? state.historyCursor : null;
			for (let batch = 0; batch < 3; batch++) {
				const page = record(
					await this.connection(state.threadId).request("thread/items/list", {
						threadId: state.threadId,
						limit: 100,
						sortDirection: "desc",
						cursor,
					}),
				);
				entries.push(...list(page.data));
				const next = text(page.nextCursor) || null;
				if (next && next === cursor)
					throw new Error(
						"Codex history did not advance. Try loading earlier messages again.",
					);
				cursor = next;
				if (!cursor) break;
			}
			const seen = new Set<string>();
			const items = entries
				.map((v) => {
					const e = record(v);
					return normalizeCodexItem(e.item, text(e.turnId));
				})
				.filter((v): v is CodexItem => v !== null)
				.filter((item) => {
					if (seen.has(item.id)) return false;
					seen.add(item.id);
					return true;
				})
				.reverse();
			const existing = new Set(state.items.map((item) => item.id));
			state.items = earlier
				? [...items.filter((item) => !existing.has(item.id)), ...state.items]
				: items;
			// Commit the cursor and items together, only after the batch succeeds.
			state.historyCursor = cursor;
		} catch (error) {
			if (
				!(error instanceof CodexRpcError) ||
				(error.code !== -32601 &&
					!/not supported yet|not implemented/i.test(error.message))
			)
				throw error;
			const turns = legacyTurns.length
				? legacyTurns
				: list(
						record(
							record(
								await this.connection(state.threadId).request("thread/read", {
									threadId: state.threadId,
									includeTurns: true,
								}),
							).thread,
						).turns,
					);
			state.items = turns.flatMap((v) => {
				const turn = record(v);
				this.rememberTurn(state, turn);
				return list(turn.items)
					.map((i) => normalizeCodexItem(i, text(turn.id)))
					.filter((i): i is CodexItem => i !== null);
			});
			state.historyCursor = null;
		}
	}
	async earlier(key: string) {
		const state = this.require(key);
		if (state.historyCursor) await this.history(state, true);
		this.publish(state);
		return state;
	}
	private require(key: string) {
		const state = this.get(key);
		if (!state?.threadId)
			throw new Error("Connect Codex before sending a message.");
		return state;
	}
	async attachment(key: string, itemId: string, index: number) {
		// The renderer selects an attachment already recorded in this pane. It cannot request arbitrary paths.
		const path = this.require(key).items.find((item) => item.id === itemId)
			?.imagePaths?.[index];
		const mime =
			path &&
			(
				{
					".png": "image/png",
					".jpg": "image/jpeg",
					".jpeg": "image/jpeg",
					".webp": "image/webp",
					".gif": "image/gif",
				} as Record<string, string>
			)[extname(path).toLowerCase()];
		if (!path || !mime)
			throw new Error("This image attachment is unavailable.");
		const file = await open(path, "r");
		try {
			const stat = await file.stat();
			if (!stat.isFile() || stat.size > 20_000_000)
				throw new Error("Image preview exceeds the size limit.");
			const bytes = await file.readFile();
			return {
				name: basename(path),
				source: `data:${mime};base64,${bytes.toString("base64")}`,
			};
		} finally {
			await file.close();
		}
	}
	async send(input: {
		key: string;
		text: string;
		model: string;
		effort: string;
		permission: CodexPermission;
		plan?: boolean;
		fast?: boolean;
		images?: string[];
		/** Mobile sends are direction for the active turn, not a second writer. */
		steerIfWorking?: boolean;
		/** Internal continuation only; ordinary messages cancel any pending resume. */
		usageContinuation?: boolean;
		canSend?: () => boolean;
	}) {
		if (input.steerIfWorking) await this.turnStarts.get(input.key);
		const state = this.require(input.key);
		assertCanWrite(input.key, "codex", state.threadId);
		if (
			input.canSend &&
			(state.status !== "idle" || state.approvals.length || !input.canSend())
		)
			throw new Error("The run or conversation changed before delivery.");
		z.array(chatImageUrlSchema)
			.max(MAX_CHAT_IMAGES)
			.parse(input.images ?? []);
		const questions = state.approvals
			.filter(isCodexUserQuestion)
			.map((a) => a.id);
		if (
			state.status === "working" &&
			(questions.length || input.steerIfWorking)
		)
			return this.steer(input);
		if (state.status !== "idle")
			throw new Error(
				"Wait for this turn to finish or stop it before sending another message.",
			);
		state.error = null;
		if (input.usageContinuation) this.usageRecovery.clear(state.key);
		else this.usageRecovery.forget(state.key);
		state.status = "working";
		state.permission = input.permission;
		state.model = input.model || state.model;
		state.effort = input.effort || state.effort;
		state.fast = input.fast ?? false;
		state.plan = input.plan ?? false;
		sessionEvents.work(input.key, "starting");
		state.workingSince = Date.now();
		state.diff = "";
		// The app-server can acknowledge a turn long before echoing its user item.
		// Keep the submitted prompt in the main-process snapshot across tab switches.
		const optimistic: CodexItem = {
			id: `local-user-${randomUUID()}`,
			turnId: "",
			kind: "user",
			title: "User message",
			text: input.text,
			images: input.images,
			startedAt: state.workingSince,
		};
		state.items.push(optimistic);
		this.publish(state);
		try {
			const skills = /(?:^|\s)\$[\w.:-]+/.test(input.text)
				? mentionedSkills(input.text, await this.skills(state.cwd))
				: [];
			const permissions =
				input.permission === "full-access"
					? {
							approvalPolicy: "never",
							sandboxPolicy: { type: "dangerFullAccess" },
						}
					: input.permission === "read-only"
						? {
								approvalPolicy: "on-request",
								sandboxPolicy: { type: "readOnly" },
							}
						: {
								approvalPolicy: "on-request",
								sandboxPolicy: {
									type: "workspaceWrite",
									writableRoots: [state.cwd],
									networkAccess: false,
									excludeTmpdirEnvVar: false,
									excludeSlashTmp: false,
								},
							};
			if (
				this.sessions.get(input.key) !== state ||
				(input.canSend && !input.canSend()) ||
				(input.usageContinuation && !this.usageRecovery.isContinuing(input.key))
			)
				throw new Error("Continuation canceled.");
			const started = this.connection(state.threadId).request("turn/start", {
				threadId: state.threadId,
				input: [
					{ type: "text", text: input.text, text_elements: [] },
					...skills,
					...(input.images ?? []).map((url) => ({ type: "image", url })),
				],
				...(input.model ? { model: input.model } : {}),
				...(input.effort ? { effort: input.effort } : {}),
				...permissions,
				serviceTier: input.fast ? "fast" : "default",
				collaborationMode: {
					mode: input.plan ? "plan" : "default",
					settings: {
						model: input.model || state.model,
						reasoning_effort: input.effort || state.effort,
						developer_instructions: `Use gatedspace_browser.request_user_input_async with session="codex:${input.key}" for questions and choices. A question written as chat text is not a question card. Continue independent work after asking; await the user reply for dependent decisions.`,
					},
				},
			});
			this.turnStarts.set(input.key, started);
			const result = record(await started);
			this.dismissQuestions(state, questions);
			this.names.firstPrompt({ provider: "codex", key: input.key }, input.text);
			const startedId = text(record(result.turn).id);
			if (state.status === "working") {
				state.turnId = startedId || state.turnId;
				if (startedId) sessionEvents.bindTurn(state.key, startedId);
			}
			this.rememberTurn(state, result.turn, "inProgress");
			optimistic.turnId ||= startedId || state.turnId || "";
			for (const item of list(record(result.turn).items))
				this.upsert(state, item, optimistic.turnId);
			state.model = input.model;
			state.effort = input.effort;
			this.publish(state);
		} catch (error) {
			// A rejected turn remains in the composer for retry, not as a sent message.
			state.items = state.items.filter((item) => item.id !== optimistic.id);
			state.status = /thread not loaded|connection closed|not connected/i.test(
				error instanceof Error ? error.message : String(error),
			)
				? "error"
				: "idle";
			this.recordFailure(state, error);
			this.finishActivity(state, "failed");
			this.publish(state);
			throw error;
		} finally {
			this.turnStarts.delete(input.key);
		}
	}
	async steer(input: { key: string; text: string; images?: string[] }) {
		await this.turnStarts.get(input.key);
		const state = this.require(input.key);
		assertCanWrite(input.key, "codex", state.threadId);
		z.array(chatImageUrlSchema)
			.max(MAX_CHAT_IMAGES)
			.parse(input.images ?? []);
		if (state.status !== "working" || !state.turnId)
			throw new Error(
				"This turn has finished. Resume the queue to send a new turn.",
			);
		const turnId = state.turnId;
		const questions = state.approvals
			.filter(isCodexUserQuestion)
			.map((a) => a.id);
		const optimistic: CodexItem = {
			id: `local-user-${randomUUID()}`,
			turnId,
			kind: "user",
			title: "User message",
			text: input.text,
			images: input.images,
		};
		// Insert before requesting so an early server echo replaces this item.
		state.items.push(optimistic);
		this.publish(state);
		try {
			await this.connection(state.threadId).request("turn/steer", {
				threadId: state.threadId,
				expectedTurnId: turnId,
				input: [
					{ type: "text", text: input.text, text_elements: [] },
					...(input.images ?? []).map((url) => ({ type: "image", url })),
				],
			});
			// Only clear questions after the user's message was accepted. Never
			// decide a permission request or discard a question on a failed send.
			this.dismissQuestions(state, questions);
		} catch (error) {
			state.items = state.items.filter((item) => item.id !== optimistic.id);
			this.publish(state);
			throw error;
		}
	}
	async interrupt(key: string) {
		this.usageRecovery.cancel(key);
		sessionEvents.status(key, "idle");
		computerUseService.release(`codex:${key}`);
		// Stop/close can arrive before turn/start has returned its turn ID.
		await this.turnStarts.get(key)?.catch(() => {});
		const state = this.require(key);
		if (state.turnId)
			await this.connection(state.threadId).request("turn/interrupt", {
				threadId: state.threadId,
				turnId: state.turnId,
			});
	}
	async command(key: string, command: "review" | "compact", args?: string) {
		const state = this.require(key);
		assertCanWrite(key, "codex", state.threadId);
		if (state.status !== "idle")
			throw new Error("Wait for Codex to finish before running this command.");
		state.status = "working";
		state.error = null;
		this.usageRecovery.clear(state.key);
		sessionEvents.work(key, "starting");
		state.workingSince = Date.now();
		this.publish(state);
		try {
			const started = this.connection(state.threadId).request(
				command === "review" ? "review/start" : "thread/compact/start",
				command === "review"
					? {
							threadId: state.threadId,
							target: args
								? { type: "custom", instructions: args }
								: { type: "uncommittedChanges" },
							delivery: "inline",
						}
					: { threadId: state.threadId },
			);
			this.turnStarts.set(key, started);
			const result = record(await started);
			if (state.status === "working")
				state.turnId = text(record(result.turn).id) || state.turnId;
			if (state.turnId) sessionEvents.bindTurn(state.key, state.turnId);
			this.rememberTurn(state, result.turn, "inProgress");
			this.publish(state);
		} catch (error) {
			state.status = "idle";
			this.recordFailure(state, error);
			this.finishActivity(state, "failed");
			this.publish(state);
			throw error;
		} finally {
			this.turnStarts.delete(key);
		}
	}
	private notification(
		message: Record<string, unknown>,
		accountId = "default",
	) {
		const method = text(message.method);
		const p = record(message.params);
		const threadId = text(p.threadId) || text(record(p.thread).id);
		const state = [...this.sessions.values()].find(
			(s) => s.threadId === threadId,
		);
		if (!state || (state.accountId ?? "default") !== accountId) return;
		const turnId = text(p.turnId) || state.turnId || "";
		if (method === "turn/started") {
			state.turnId = text(record(p.turn).id);
			sessionEvents.bindTurn(state.key, state.turnId || "starting");
			state.status = "working";
			state.workingSince ??= Date.now();
			this.rememberTurn(state, p.turn, "inProgress");
			const pending = state.items.find(
				(item) => item.id.startsWith("local-user-") && !item.turnId,
			);
			if (pending) pending.turnId = state.turnId || "";
			for (const item of list(record(p.turn).items))
				this.upsert(state, item, state.turnId || "");
		}
		if (method === "turn/completed") {
			const turn = record(p.turn);
			// A delayed completion for an older turn must not stop/notify a newer turn.
			if (state.turnId && text(turn.id) && state.turnId !== text(turn.id))
				return;
			for (const item of list(turn.items))
				this.upsert(state, item, text(turn.id) || turnId, "completed");
			this.rememberTurn(
				state,
				{ ...turn, id: text(turn.id) || turnId },
				text(turn.status) || "completed",
			);
			if (turn.error) this.recordFailure(state, turn.error);
			this.finishActivity(
				state,
				state.usageLimit ? "failed" : text(turn.status) || "completed",
			);
			// Some clients finish a streamed message without an item/completed
			// payload. Recover only the newest conversation message for this turn.
			if (
				!state.usageLimit &&
				!turn.error &&
				(!turn.status || turn.status === "completed")
			) {
				const lastMessage = state.items
					.filter((item) => item.kind !== "activity")
					.at(-1);
				if (lastMessage?.turnId === (text(turn.id) || turnId))
					this.recoverQuestion(state, lastMessage);
			}
			state.status = "idle";
			state.turnId = null;
			state.error =
				text(record(turn.error).message) ||
				(state.usageLimit ? state.error : null) ||
				(turn.status === "interrupted" ? STOPPED_NOTICE : null);
			state.approvals = state.approvals.filter(
				(approval) => approval.isBlocking === false,
			);
			for (const [id, request] of this.requests) {
				if (
					request.key === state.key &&
					!state.approvals.some((a) => a.id === id)
				)
					this.requests.delete(id);
			}
			sessionEvents.finish(
				state.key,
				text(turn.id) || turnId,
				turn.status === "completed" && !turn.error && !state.usageLimit,
				state.approvals.length > 0,
			);
		}
		if (method === "serverRequest/resolved") {
			const token = `${accountId === "default" ? "" : `${accountId}:`}${typeof p.requestId}:${p.requestId}`;
			if (this.requests.get(token)?.key === state.key) {
				this.requests.delete(token);
				state.approvals = state.approvals.filter((a) => a.id !== token);
			}
		}
		if (method === "error") {
			state.error = text(record(p.error).message) || text(p.message);
			if (!p.willRetry) this.recordFailure(state, p.error ?? p.message);
			if (!p.willRetry) {
				this.finishActivity(state, "failed");
				state.status = "idle";
				state.turnId = null;
			}
		}
		if (method === "thread/name/updated")
			state.title = text(p.threadName) || state.title;
		if (method === "turn/diff/updated") {
			state.diff = text(p.diff);
			if (turnId) {
				state.turns ??= [];
				let turn = state.turns.find((entry) => entry.id === turnId);
				if (!turn) {
					turn = { id: turnId, status: "inProgress" };
					state.turns.push(turn);
				}
				turn.diff = state.diff;
			}
		}
		if (method === "thread/tokenUsage/updated") {
			const usage = record(p.tokenUsage);
			const last = record(usage.last);
			state.contextTokens = Number(last.totalTokens) || null;
			state.contextWindow = Number(usage.modelContextWindow) || null;
		}
		if (method === "item/started" || method === "item/completed") {
			this.upsert(
				state,
				p.item,
				turnId,
				method === "item/started" ? "inProgress" : "completed",
			);
		}
		if (method === "thread/compacted") {
			// Older app servers report completion without an item id.
			const item = state.items.findLast(
				(entry) =>
					entry.turnId === turnId &&
					entry.activityType === "contextCompaction" &&
					entry.status === "inProgress",
			);
			if (item)
				this.upsert(
					state,
					{ id: item.id, type: "contextCompaction" },
					turnId,
					"completed",
				);
		}
		const deltaTypes: Record<string, string> = {
			"item/agentMessage/delta": "agentMessage",
			"item/commandExecution/outputDelta": "commandExecution",
			"item/reasoning/summaryTextDelta": "reasoning",
			"item/plan/delta": "plan",
			"item/fileChange/outputDelta": "fileChange",
		};
		const deltaType = deltaTypes[method];
		if (deltaType) {
			const itemId = text(p.itemId);
			let item = state.items.find((i) => i.id === itemId);
			if (!item && itemId) {
				this.upsert(
					state,
					{ id: itemId, type: deltaType },
					turnId,
					"inProgress",
				);
				item = state.items.find((i) => i.id === itemId);
			}
			if (item && !item.completedAt) item.text += text(p.delta);
		}
		if (
			method === "item/reasoning/summaryPartAdded" ||
			method === "item/mcpToolCall/progress"
		) {
			const item = state.items.find((i) => i.id === p.itemId);
			if (item && !item.completedAt)
				item.text += method.endsWith("progress")
					? `${item.text ? "\n" : ""}${text(p.message)}`
					: item.text
						? "\n\n"
						: "";
		}
		this.publish(state);
	}
	private rememberTurn(
		state: CodexSessionState,
		value: unknown,
		fallback?: string,
	) {
		const turn = record(value);
		const id = text(turn.id);
		if (!id) return;
		state.turns ??= [];
		const turns = state.turns;
		const previous = turns.find((t) => t.id === id);
		// A delayed turn/start response must not reopen a completed turn.
		if (previous?.completedAt && fallback === "inProgress") return;
		const status = text(turn.status) || fallback || "completed";
		const start = finiteNumber(turn.startedAt);
		const end = finiteNumber(turn.completedAt);
		const next = {
			id,
			status,
			startedAt:
				start !== undefined
					? start * 1000
					: (previous?.startedAt ??
						(fallback ? state.workingSince : undefined)),
			completedAt:
				end !== undefined
					? end * 1000
					: (previous?.completedAt ??
						(fallback && status !== "inProgress" ? Date.now() : undefined)),
			durationMs: finiteNumber(turn.durationMs) ?? previous?.durationMs,
			diff: text(turn.diff) || previous?.diff,
		};
		if (previous) Object.assign(previous, next);
		else turns.push(next);
	}
	private finishActivity(state: CodexSessionState, status: string) {
		if (status === "completed")
			void computerUseService.pause(`codex:${state.key}`);
		else computerUseService.release(`codex:${state.key}`);
		if (state.turnId)
			this.rememberTurn(state, { id: state.turnId, status }, status);
		for (const item of state.items) {
			if (item.status !== "inProgress") continue;
			item.status = status;
			item.completedAt ??= Date.now();
		}
		state.workingSince = undefined;
	}
	private upsert(
		state: CodexSessionState,
		value: unknown,
		turnId: string,
		lifecycle?: string,
	) {
		const item = normalizeCodexItem(value, turnId);
		if (!item) return;
		let index = state.items.findIndex((entry) => entry.id === item.id);
		if (index < 0 && item.kind === "user") {
			index = state.items.findIndex(
				(entry) =>
					entry.id.startsWith("local-user-") &&
					(entry.turnId === turnId ||
						(!entry.turnId && state.status === "working")) &&
					entry.text === item.text,
			);
		}
		const previous = index < 0 ? undefined : state.items[index];
		if (previous?.completedAt && lifecycle === "inProgress") return;
		item.status ||= lifecycle;
		item.startedAt =
			previous?.startedAt ??
			(lifecycle === "inProgress" ? Date.now() : undefined);
		item.completedAt =
			previous?.completedAt ??
			(lifecycle === "completed" ? Date.now() : undefined);
		if (previous && !item.text) item.text = previous.text;
		if (
			previous?.images?.length &&
			!item.images?.length &&
			!item.imagePaths?.length
		)
			item.images = previous.images;
		if (index < 0) state.items.push(item);
		else state.items[index] = item;
		if (
			lifecycle === "completed" &&
			state.status === "working" &&
			(!state.turnId || state.turnId === turnId)
		)
			this.recoverQuestion(state, item);
	}
	private recoverQuestion(state: CodexSessionState, item: CodexItem) {
		if (item.kind !== "assistant") return;
		const token = `reply:${state.key}:${item.id}`;
		if (this.recoveredQuestions.has(token)) return;
		const question = questionChoices(item.text);
		if (!question || state.approvals.some((a) => a.questions.length > 0))
			return;
		this.recoveredQuestions.add(token);
		this.requests.set(token, {
			id: token,
			key: state.key,
			method: "gatedspace/requestUserInput",
		});
		state.approvals.push({
			id: token,
			method: "gatedspace/requestUserInput",
			title: "Choose a reply",
			detail: "",
			turnId: item.turnId,
			isBlocking: false,
			sourceItemId: item.id,
			questions: [{ id: "0", ...question }],
		});
	}
	private clearRecoveredQuestions(state: CodexSessionState) {
		for (const approval of state.approvals)
			if (approval.sourceItemId) this.requests.delete(approval.id);
		state.approvals = state.approvals.filter((a) => !a.sourceItemId);
	}
	private approval(
		message: Record<string, unknown>,
		transport = this.transport,
		accountId = "default",
	) {
		const p = record(message.params);
		const method = text(message.method);
		const id = message.id;
		if (typeof id !== "string" && typeof id !== "number") return;
		const state = [...this.sessions.values()].find(
			(s) => s.threadId === p.threadId,
		);
		const supported = [
			"item/commandExecution/requestApproval",
			"item/fileChange/requestApproval",
			"item/tool/requestUserInput",
			"mcpServer/elicitation/request",
		];
		if (method === "account/chatgptAuthTokens/refresh") return;
		if (
			!state ||
			(state.accountId ?? "default") !== accountId ||
			!supported.includes(method)
		) {
			transport.reject(
				id,
				`GatedSpace does not support this request: ${method}`,
			);
			return;
		}
		const token = `${accountId === "default" ? "" : `${accountId}:`}${typeof id}:${id}`;
		if (this.requests.has(token)) return;
		if (method === "mcpServer/elicitation/request") {
			// MCP approvals are not command approvals: the response uses action,
			// content and _meta. Rejecting this unknown RPC silently denied every
			// sidebar tool before it could reach GatedSpace's browser service.
			this.requests.set(token, { id, key: state.key, method, elicitation: p });
			const form = record(p.requestedSchema);
			const fields = Object.entries(record(form.properties));
			const supportedForm =
				["form", "openai/form", "openaiForm"].includes(text(p.mode)) &&
				fields.every(([, value]) =>
					["string", "boolean", "number", "integer"].includes(
						text(record(value).type),
					),
				);
			state.approvals.push({
				id: token,
				method,
				turnId: text(p.turnId),
				isBlocking: true,
				title: `${text(p.serverName) || "Tool"} needs approval`,
				detail:
					text(p.message) +
					(!supportedForm
						? "\nThis request needs a form or verification flow GatedSpace cannot display yet. Decline it and use the service directly."
						: ""),
				acceptDisabled: !supportedForm,
				questions: supportedForm
					? fields.map(([name, value]) => {
							const field = record(value);
							return {
								id: name,
								question: text(field.title) || name,
								secret: field.format === "password",
								options:
									field.type === "boolean"
										? ["Yes", "No"]
										: list(field.enum).map(text),
							};
						})
					: [],
			});
			this.publish(state);
			return;
		}
		this.clearRecoveredQuestions(state);
		this.requests.set(token, { id, key: state.key, method });
		state.approvals.push({
			id: token,
			method,
			turnId: text(p.turnId),
			isBlocking:
				!method.endsWith("requestUserInput") || p.isBlocking !== false,
			title: method.endsWith("requestUserInput")
				? "Codex needs your input"
				: "Approval needed",
			detail:
				text(p.reason) ||
				text(p.command) ||
				(method.endsWith("requestUserInput")
					? ""
					: "Allow Codex to make the requested change?"),
			questions: list(p.questions).map((v) => {
				const q = record(v);
				return {
					id: text(q.id),
					question: text(q.question) || text(q.title),
					options: list(q.options).map((o) => text(o) || text(record(o).label)),
					descriptions: list(q.options).map((o) => text(record(o).description)),
					secret: q.isSecret === true,
				};
			}),
		});
		this.publish(state);
	}
	private queueQuestion(input: AsyncQuestionInput) {
		const key = input.session.replace(/^codex:/, "");
		const state = this.require(key);
		if (state.status !== "working")
			throw new Error("Questions must belong to an active Codex task.");
		this.clearRecoveredQuestions(state);
		const id = `question:${randomUUID()}`;
		const method = "gatedspace/requestUserInput";
		this.requests.set(id, { id, key, method });
		state.approvals.push({
			id,
			method,
			title: "Codex needs your input",
			detail: "",
			isBlocking: false,
			turnId: state.turnId ?? "",
			questions: input.questions.map((q, index) => ({
				id: String(index),
				question: q.title,
				options: q.options ?? [],
			})),
		});
		this.publish(state);
		return id;
	}
	async notifyComputerEnabled(key: string) {
		const state = this.require(key);
		await this.deliverQuestionAnswer(
			state,
			`computer:${randomUUID()}`,
			{},
			COMPUTER_ENABLED_MESSAGE,
		);
	}
	private async deliverQuestionAnswer(
		state: CodexSessionState,
		id: string,
		answers: Record<string, string>,
		messageOverride?: string,
	) {
		if (this.answering.has(id))
			throw new Error("This answer is already being sent.");
		this.answering.add(id);
		const card = state.approvals.find((a) => a.id === id);
		const message =
			messageOverride ?? formatQuestionReply(card?.questions ?? [], answers);
		const input = [{ type: "text", text: message, text_elements: [] }];
		// A question can steer a running turn or start the next one. Insert
		// once before either RPC so an early echo reconciles in the same slot.
		const reply: CodexItem | undefined =
			card && !card.questions.some((q) => q.secret)
				? {
						id: `local-user-${randomUUID()}`,
						turnId: "",
						kind: "user",
						title: "Question reply",
						text: message,
						startedAt: Date.now(),
						pendingQuestionId: id,
					}
				: undefined;
		try {
			await this.turnStarts.get(state.key);
			if (reply) {
				reply.turnId = state.turnId ?? "";
				state.items.push(reply);
			}
			let delivered = false;
			if (state.status === "working" && state.turnId) {
				if (reply) this.publish(state);
				try {
					await this.connection(state.threadId).request("turn/steer", {
						threadId: state.threadId,
						expectedTurnId: state.turnId,
						input,
					});
					delivered = true;
				} catch (error) {
					// Completion may race a click. Retry as a new turn only after the
					// server has told us this turn ended; ambiguous errors stay retryable.
					if (
						state.turnId ||
						!/no active turn|not active|turn.*completed/i.test(String(error))
					)
						throw error;
				}
			}
			if (!delivered) {
				const previousStatus = state.status;
				if (previousStatus !== "idle")
					throw new Error("Reconnect the session before sending your answer.");
				if (reply) reply.turnId = "";
				state.status = "working";
				sessionEvents.work(state.key, "starting");
				state.workingSince = Date.now();
				this.publish(state);
				try {
					// Omit permission/model overrides: preserve the session's settings.
					const started = this.connection(state.threadId).request(
						"turn/start",
						{
							threadId: state.threadId,
							input,
						},
					);
					this.turnStarts.set(state.key, started);
					const result = record(await started);
					const startedId = text(record(result.turn).id);
					if (state.status === "working")
						state.turnId = startedId || state.turnId;
					if (state.turnId) sessionEvents.bindTurn(state.key, state.turnId);
					this.rememberTurn(state, result.turn, "inProgress");
					if (reply) reply.turnId ||= startedId || state.turnId || "";
					for (const item of list(record(result.turn).items))
						this.upsert(state, item, startedId || state.turnId || "");
				} catch (error) {
					state.status = previousStatus;
					state.workingSince = undefined;
					throw error;
				} finally {
					this.turnStarts.delete(state.key);
				}
			}
			if (reply) delete reply.pendingQuestionId;
			this.requests.delete(id);
			state.approvals = state.approvals.filter((a) => a.id !== id);
		} catch (error) {
			if (reply) state.items = state.items.filter((item) => item !== reply);
			throw error;
		} finally {
			this.answering.delete(id);
			this.publish(state);
		}
	}
	private dismissQuestions(state: CodexSessionState, ids: string[]) {
		for (const id of ids) {
			if (this.answering.has(id)) continue;
			const approval = state.approvals.find((a) => a.id === id);
			const pending = this.requests.get(id);
			if (!approval || !pending || !isCodexUserQuestion(approval)) continue;
			if (pending.method !== "gatedspace/requestUserInput")
				this.connection(state.threadId).respond(pending.id, { answers: {} });
			this.requests.delete(id);
			state.approvals = state.approvals.filter((a) => a.id !== id);
		}
		this.publish(state);
	}
	answer(
		key: string,
		id: string,
		allow: boolean,
		answers?: Record<string, string>,
	) {
		const pending = this.requests.get(id);
		if (!pending || pending.key !== key)
			throw new Error("This request is no longer pending.");
		const state = this.require(key);
		const approval = state.approvals.find((a) => a.id === id);
		if (pending.elicitation) {
			if (allow && approval?.acceptDisabled)
				throw new Error("This verification flow is not supported here.");
			const content: Record<string, unknown> = {};
			if (allow) {
				for (const [name, value] of Object.entries(
					record(record(pending.elicitation.requestedSchema).properties),
				)) {
					const field = record(value);
					const answer = answers?.[name];
					if (!answer?.trim())
						throw new Error("Answer each field before sending.");
					if (list(field.enum).length && !list(field.enum).includes(answer))
						throw new Error("Choose one of the provided values.");
					if (field.type === "boolean") {
						if (!["Yes", "No"].includes(answer))
							throw new Error("Choose Yes or No.");
						content[name] = answer === "Yes";
					} else if (field.type === "number" || field.type === "integer") {
						const number = Number(answer);
						if (
							!Number.isFinite(number) ||
							(field.type === "integer" && !Number.isInteger(number))
						)
							throw new Error("Enter a valid number.");
						content[name] = number;
					} else content[name] = answer;
				}
			}
			this.connection(this.get(pending.key)?.threadId).respond(pending.id, {
				action: allow ? "accept" : "decline",
				content: allow ? content : null,
				_meta: null,
			});
			this.requests.delete(id);
			state.approvals = state.approvals.filter((a) => a.id !== id);
			this.publish(state);
			return;
		}
		if (pending.method.endsWith("requestUserInput") && !allow) {
			if (
				pending.method === "gatedspace/requestUserInput" &&
				!approval?.sourceItemId
			)
				return this.deliverQuestionAnswer(
					state,
					id,
					{},
					dismissedQuestions +
						(approval?.questions.map((q) => q.question).join("\n") ?? ""),
				);
			this.dismissQuestions(state, [id]);
			return;
		}
		if (
			pending.method.endsWith("requestUserInput") &&
			(!approval?.questions.length ||
				approval.questions.some((q) => !answers?.[q.id]?.trim()) ||
				Object.keys(answers ?? {}).some(
					(name) => !approval.questions.some((q) => q.id === name),
				))
		) {
			throw new Error("Answer each question before sending.");
		}
		if (pending.method === "gatedspace/requestUserInput")
			return this.deliverQuestionAnswer(state, id, answers ?? {});
		const result = pending.method.endsWith("requestUserInput")
			? {
					answers: Object.fromEntries(
						Object.entries(answers ?? {}).map(([name, answer]) => [
							name,
							{ answers: [answer] },
						]),
					),
				}
			: { decision: allow ? "accept" : "decline" };
		this.connection(this.get(pending.key)?.threadId).respond(
			pending.id,
			result,
		);
		// Native input requests resolve by RPC without a user-message echo.
		// Permission forms and secret answers must never enter the transcript.
		if (
			allow &&
			approval &&
			isCodexUserQuestion(approval) &&
			!approval.questions.some((q) => q.secret)
		) {
			state.items.push({
				id: `local-reply-${randomUUID()}`,
				turnId: state.turnId || approval.turnId || "",
				kind: "user",
				title: "Question reply",
				text: formatQuestionReply(approval.questions, answers ?? {}),
				startedAt: Date.now(),
			});
		}
		this.requests.delete(id);
		state.approvals = state.approvals.filter((a) => a.id !== id);
		this.publish(state);
	}
	async close(key: string) {
		this.usageRecovery.forget(key);
		computerUseService.dismissRequest(`codex:${key}`);
		computerUseService.release(`codex:${key}`);
		await this.starts.get(key)?.catch(() => {});
		sessionEvents.close(key);
		const state = this.get(key);
		if (!state) return;
		if (state.status === "working") await this.interrupt(key).catch(() => {});
		for (const [id, request] of this.requests)
			if (request.key === key) {
				if (request.elicitation)
					this.connection(state.threadId).respond(request.id, {
						action: "cancel",
						content: null,
						_meta: null,
					});
				else if (request.method !== "gatedspace/requestUserInput")
					this.connection(state.threadId).reject(request.id, "Pane closed");
				this.requests.delete(id);
			}
		this.sessions.delete(key);
		for (const token of this.recoveredQuestions)
			if (token.startsWith(`reply:${key}:`))
				this.recoveredQuestions.delete(token);
		agentBrowserService.unregister(`codex:${key}`);
		clearTimeout(this.timers.get(key));
		this.timers.delete(key);
		if (state.threadId)
			await this.connection(state.threadId)
				.request("thread/unsubscribe", { threadId: state.threadId })
				.catch(() => {});
	}
	dispose() {
		this.usageRecovery.dispose();
		this.names.off("change", this.refreshNames);
		void computerUseService.stop();
		for (const key of this.sessions.keys()) {
			sessionEvents.close(key);
			agentBrowserService.unregister(`codex:${key}`);
		}
		for (const timer of this.timers.values()) clearTimeout(timer);
		this.timers.clear();
		this.recoveredQuestions.clear();
		for (const transport of this.connections.values()) transport.dispose();
		this.connections.clear();
	}
}

export const codexSessionManager = new CodexSessionManager(
	new CodexTransport(),
	sessionNames,
	codexProfiles,
);
