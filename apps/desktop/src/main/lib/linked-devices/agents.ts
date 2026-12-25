import { randomUUID } from "node:crypto";
import { getHostId } from "@superset/shared/host-info";
import { createClaudeSessionRouter } from "lib/trpc/routers/claude-session";
import { createCodexSessionRouter } from "lib/trpc/routers/codex-session";
import { createGeminiSessionRouter } from "lib/trpc/routers/gemini-session";
import { createSessionQueueRouter } from "lib/trpc/routers/session-queue";
import { createOllamaRouter } from "main/lib/ollama/integration";
import type { ClaudeStreamEvent } from "shared/claude-session/events";
import { DEFAULT_CLAUDE_MODEL } from "shared/claude-session/models";
import {
	historyBeforeLive,
	type LinkedClaudeReplay,
} from "shared/linked-claude";
import type { PublishedLayout } from "shared/linked-devices";
import {
	type LinkedCall,
	paneKeySchema,
	type SessionRef,
	sessionRefSchema,
	supportsOllama,
	workspaceIdSchema,
} from "shared/linked-devices";
import {
	codexModeOf,
	fullAccess,
	modeRequest,
	resolveModeTarget,
} from "shared/linked-mode";
import { resolveSessionName } from "shared/session-names";
import { z } from "zod";
import { agentBrowserService } from "../browser/agent-browser-service";
import { browserManager } from "../browser/browser-manager";
import { getSessionCost } from "../claude-session/cost-store";
import { claudeSessionManager as claude } from "../claude-session/session-manager";
import { loadSessionTranscript } from "../claude-session/transcript";
import { resolveActiveConfigDir } from "../claude-session/transport";
import { codexSessionManager as codex } from "../codex-session/session-manager";
import { geminiSessionManager as gemini } from "../gemini-session/session-manager";
import { getHostServiceCoordinator } from "../host-service-coordinator";
import { listBridgeWorkspaceTargets } from "../mobile-bridge/workspace-targets";
import { sessionEvents } from "../notifications/session-events";
import { sessionNames } from "../session-names";
import { authorize, resolveSessionRename, SingleDelivery } from "./access";
import type { HostApi } from "./host";
import { PreviewRelay } from "./previews";

const openInput = z
	.object({
		provider: sessionRefSchema.shape.provider,
		workspaceId: workspaceIdSchema,
		resumeKey: paneKeySchema.optional(),
	})
	.strict();
const rawInput = z.record(z.string(), z.unknown());
const keyInput = z.object({
	key: paneKeySchema,
	workspaceId: workspaceIdSchema,
});

/** Only the native session routers are reachable. Never expose the root IPC
 * router, account setup, launching arbitrary binaries, or computer control. */
function callers() {
	return {
		codexSession: createCodexSessionRouter().createCaller({}),
		claudeSession: createClaudeSessionRouter().createCaller({}),
		geminiSession: createGeminiSessionRouter().createCaller({}),
		ollama: createOllamaRouter().createCaller({}),
		sessionQueue: createSessionQueueRouter().createCaller({}),
	};
}

export function createDesktopAgents(changed: () => void) {
	const machineId = getHostId();
	const native = callers();
	const deliveries = new SingleDelivery();
	// Scroll bursts must never evict or crowd out real session actions.
	const previewActions = new SingleDelivery(3072);
	const previews = new PreviewRelay(
		(key) => {
			// A frame needs two identity checks. Don't rebuild the whole
			// session list or look up display names at the frame rate.
			const pane = panes.get(key);
			if (!pane?.previews?.length) return;
			const ref = awaitingLayout.get(key) ?? pane;
			const binding = currentBinding(ref, sessionEvents.get(key));
			if (!binding) return;
			return { ...ref, sessionId: binding.sessionId, previews: pane.previews };
		},
		agentBrowserService,
		(id) => browserManager.getWebContents(id),
	);
	const awaitingLayout = new Map<string, SessionRef>();
	const openedFromLaptop = new Set<string>();
	let organization: string | null = null;
	let workspaceIds = new Set<string>();
	let panes = new Map<string, SessionRef>();
	const listeners = new Set<() => void>();
	const notify = () => {
		for (const listener of listeners) listener();
	};

	function currentBinding(
		ref: SessionRef,
		row: ReturnType<typeof sessionEvents.get>,
	) {
		if (!organization || !workspaceIds.has(ref.workspaceId)) return;
		if (
			row &&
			(row.provider !== ref.provider ||
				(row.workspaceId && row.workspaceId !== ref.workspaceId))
		)
			return;
		const codexState =
			ref.provider === "codex" ? codex.get(ref.key) : undefined;
		const claudeState =
			ref.provider === "claude" ? claude.getAttachment(ref.key) : undefined;
		const sessionId =
			codexState?.threadId ||
			claudeState?.sessionId ||
			row?.sessionId ||
			ref.sessionId;
		return { codexState, claudeState, sessionId };
	}

	function getSessions() {
		const refs = new Map([...panes, ...awaitingLayout]);
		const live = new Map(sessionEvents.list().map((row) => [row.key, row]));
		for (const row of live.values()) {
			if (!row.workspaceId || refs.has(row.key)) continue;
			const parsed = sessionRefSchema.safeParse({
				key: row.key,
				workspaceId: row.workspaceId,
				provider: row.provider,
				title: row.title ?? row.provider,
				sessionId: row.sessionId || undefined,
			});
			if (parsed.success) refs.set(row.key, parsed.data);
		}
		const result = new Map<string, SessionRef>();
		for (const ref of refs.values()) {
			if (ref.provider === "ollama" && !supportsOllama()) continue;
			const row = live.get(ref.key);
			const binding = currentBinding(ref, row);
			if (!binding) continue;
			const { codexState, claudeState, sessionId } = binding;
			const nameRef = {
				provider: ref.provider,
				key: ref.key,
				id: ref.provider === "ollama" ? undefined : sessionId,
			};
			const label = sessionNames.get(nameRef);
			const manualTitle =
				resolveSessionName(sessionNames.read(), nameRef)?.source === "manual";
			const active =
				!!row || !!codexState || !!claudeState || ref.provider === "ollama";
			const slot = sessionRefSchema.safeParse({
				...ref,
				previews: panes.get(ref.key)?.previews,
				manualTitle: manualTitle || undefined,
				title: (label || row?.title || codexState?.title || ref.title).slice(
					0,
					256,
				),
				sessionId,
				mode: claudeState ? (claudeState.mode ?? "manual") : undefined,
				codexMode: codexState ? codexModeOf(codexState) : undefined,
				status: active ? (row?.status ?? "idle") : "dormant",
				turnId: row?.turnId,
				usageBlocked: row?.usageBlocked,
			});
			if (slot.success) result.set(ref.key, slot.data);
		}
		return result;
	}

	// A Claude ID is generally assigned after the open call returned. Send
	// just the binding back to the desktop layout, including background tabs.
	const onBinding = ({
		key,
		sessionId,
	}: {
		key: string;
		sessionId: string;
	}) => {
		if (sessionEvents.get(key)?.provider === "gemini")
			sessionNames.bind("gemini", key, sessionId);
		if (!openedFromLaptop.has(key)) return;
		const ref = awaitingLayout.get(key) ?? panes.get(key);
		if (!ref || ref.sessionId === sessionId) return;
		const parsed = sessionRefSchema.safeParse({ ...ref, sessionId });
		if (!parsed.success) return;
		awaitingLayout.set(key, parsed.data);
		changed();
	};
	sessionEvents.on("bound", onBinding);

	const opening = new Map<string, Promise<SessionRef>>();
	async function open(input: unknown) {
		const { workspaceId, provider, resumeKey } = openInput.parse(input);
		if (provider === "ollama" && !supportsOllama())
			throw new Error("This provider is unavailable on the host.");
		const ref = resumeKey ? getSessions().get(resumeKey) : undefined;
		if (
			resumeKey &&
			(!ref || ref.workspaceId !== workspaceId || ref.provider !== provider)
		)
			throw new Error("Reopen this conversation on the desktop first.");
		const key = resumeKey ?? `pane-${randomUUID()}`;
		const pending = opening.get(key);
		if (pending) return pending;
		if (ref && ref.status !== "dormant") return ref;
		if (!organization || !workspaceIds.has(workspaceId))
			throw new Error("Wait for the desktop workspace to reconnect.");
		const target = listBridgeWorkspaceTargets(organization).find(
			(item) => item.id === workspaceId,
		);
		if (!target) throw new Error("This workspace is no longer on the desktop.");
		const cwd = target.cwd;
		const resumeSessionId = ref?.sessionId;
		const launch = async () => {
			if (provider === "codex") {
				await codex.start({ key, cwd, workspaceId, resumeSessionId });
			} else if (provider === "claude") {
				claude.start(
					key,
					{
						cwd,
						workspaceId,
						configDir: resolveActiveConfigDir(),
						permissionMode: "manual",
						model: DEFAULT_CLAUDE_MODEL,
						resumeSessionId,
					},
					true,
				);
			} else if (provider === "gemini") {
				await gemini.start({ key, cwd, workspaceId, resumeSessionId });
			}
			const slot: SessionRef = ref ?? {
				key,
				workspaceId,
				provider,
				title: {
					codex: "Codex",
					claude: "Claude",
					gemini: "Gemini",
					ollama: "Ollama",
				}[provider],
			};
			const sessionId = sessionEvents.get(key)?.sessionId ?? slot.sessionId;
			openedFromLaptop.add(key);
			if (!ref || sessionId !== ref.sessionId)
				awaitingLayout.set(key, { ...slot, sessionId });
			changed();
			notify();
			return getSessions().get(key) ?? slot;
		};
		const job = launch().finally(() => opening.delete(key));
		opening.set(key, job);
		return job;
	}

	function resolve(op: LinkedCall, subscription: boolean) {
		const input = rawInput.parse(op.input);
		const { key } = keyInput.parse(input);
		const ref = getSessions().get(key);
		if (!ref || ref.status === "dormant")
			throw new Error("This session is no longer open on the desktop.");
		authorize(op.path, ref, input, subscription);
		const [router, method] = op.path.split(".");
		const target = native[router as keyof typeof native];
		// Each allowlisted tRPC procedure still validates its real input schema.
		const invoke = target[method as keyof typeof target] as (
			args: unknown,
		) => Promise<unknown>;
		if (op.path === "ollama.models") return () => invoke(undefined);
		if (ref.provider === "codex") {
			const state = codex.get(key);
			if (!state) throw new Error("Codex is still starting on the desktop.");
			const currentMode = {
				permission: state.permission ?? "default",
				plan: !!state.plan,
			};
			if (op.path === "codexSession.skills") input.cwd = state.cwd;
			if (op.path === "codexSession.send") Object.assign(input, currentMode);
			if (input.preferences)
				input.preferences = {
					...rawInput.parse(input.preferences),
					...currentMode,
				};
			if (input.prompt)
				input.prompt = { ...rawInput.parse(input.prompt), ...currentMode };
			if ((method === "send" || method === "steer") && state.approvals.length)
				throw new Error(
					"Answer the open approval or question before continuing.",
				);
		}
		if (
			ref.provider === "claude" &&
			(method === "send" || method === "steer")
		) {
			const last = claude
				.getBufferedEvents(key)
				.findLast((event) => event.type === "local_permissions");
			if (last?.type === "local_permissions" && last.requests.length)
				throw new Error(
					"Answer the open approval or question before continuing.",
				);
		}
		return () => invoke(input);
	}

	const api: HostApi = {
		machineId,
		workspace: () =>
			organization
				? getHostServiceCoordinator().getConnection(organization)
				: null,
		catalog: () => ({
			machineId,
			workspaceReady: !!organization,
			supportsRename: true,
			supportsSessionModes: true,
			supportsPreviews: true,
			supportsPreviewViewport: true,
			supportsOllama: supportsOllama(),
			sessions: [...getSessions().values()],
		}),
		incoming: () => [...awaitingLayout.values()],
		onCatalogChanged(listener) {
			listeners.add(listener);
			sessionEvents.on("change", listener);
			sessionEvents.on("bound", listener);
			sessionNames.on("change", listener);
			return () => {
				listeners.delete(listener);
				sessionEvents.off("change", listener);
				sessionEvents.off("bound", listener);
				sessionNames.off("change", listener);
			};
		},
		agents: {
			call: (op) => {
				if (op.path === "linkedPreview.frame") return previews.frame(op.input);
				if (op.path === "linkedPreview.action")
					return previewActions.invoke(op, () => previews.act(op.input));
				return deliveries.invoke(op, async () => {
					if (op.path === "linkedSession.open") return open(op.input);
					if (op.path === "linkedSession.mode") {
						const { request, confirmed } = z
							.object({
								request: modeRequest,
								confirmed: z.boolean(),
							})
							.strict()
							.parse(op.input);
						const { key, mode } = request;
						resolveModeTarget(request, getSessions().get(key));
						if (fullAccess(mode) && !confirmed)
							throw new Error(
								"Confirm Full access on the paired computer first.",
							);
						if ((await native.sessionQueue.get({ key })).entries.length)
							throw new Error(
								"Finish or remove queued messages before changing permissions.",
							);
						// Revalidate after the asynchronous queue read, then apply without yielding.
						resolveModeTarget(request, getSessions().get(key));
						if (request.provider === "codex")
							codex.setLinkedMode(key, request.mode);
						else claude.setLinkedMode(key, request.mode);
						notify();
						return { mode };
					}
					if (op.path === "linkedSession.rename") {
						const { ref, title } = resolveSessionRename(
							op.input,
							getSessions(),
						);
						sessionNames.rename(ref, title);
						return { ok: true };
					}
					return resolve(op, false)();
				});
			},
			async subscribe(op, listener, onError) {
				const invoke = resolve(op, true);
				if (op.path === "claudeSession.stream") {
					const { key } = keyInput.parse(op.input);
					const sessionId = getSessions().get(key)?.sessionId;
					const history = sessionId
						? await loadSessionTranscript(sessionId)
						: [];
					// Validate again after the asynchronous disk read. No events
					// can fall between reading the buffer and registering this listener.
					resolve(op, true);
					const current = getSessions().get(key)?.sessionId;
					if (sessionId && current !== sessionId)
						throw new Error(
							"This conversation changed while opening. Reopen the pane.",
						);
					const live = claude.getBufferedEvents(key);
					const replay: LinkedClaudeReplay = {
						type: "linked_replay",
						past: historyBeforeLive(history, live),
						live,
						costUsd: sessionId ? getSessionCost(sessionId) : 0,
						mode: claude.getSessionMode(key),
						effort: claude.getSessionEffort(key),
					};
					listener(replay);
					const handler = (event: ClaudeStreamEvent) => listener(event);
					claude.on(`event:${key}`, handler);
					claude.on(`mode:${key}`, handler);
					return () => {
						claude.off(`event:${key}`, handler);
						claude.off(`mode:${key}`, handler);
					};
				}
				const observable = (await invoke()) as {
					subscribe(observer: {
						next: (value: unknown) => void;
						error: (error: unknown) => void;
					}): { unsubscribe(): void };
				};
				const subscription = observable.subscribe({
					next: listener,
					error: onError,
				});
				return () => subscription.unsubscribe();
			},
		},
	};
	return {
		api,
		sessions: getSessions,
		workspaces: () =>
			organization
				? listBridgeWorkspaceTargets(organization).filter((item) =>
						workspaceIds.has(item.id),
					)
				: [],
		queued: async (key: string) =>
			(await native.sessionQueue.get({ key })).entries.length > 0,
		notify,
		adopt(ref: SessionRef) {
			if (!panes.has(ref.key)) awaitingLayout.set(ref.key, ref);
			openedFromLaptop.add(ref.key);
			if (ref.title)
				sessionNames.rename(
					{ key: ref.key, provider: ref.provider, id: ref.sessionId },
					ref.title,
				);
			changed();
			notify();
		},
		dispose() {
			sessionEvents.off("bound", onBinding);
			organization = null;
			workspaceIds.clear();
			panes.clear();
			awaitingLayout.clear();
			openedFromLaptop.clear();
			listeners.clear();
		},
		publish(layout: PublishedLayout) {
			organization = layout.organizationId;
			workspaceIds = new Set(layout.workspaceIds);
			const slots = layout.sessions;
			panes = new Map(slots.map((ref) => [ref.key, ref]));
			let adopted = false;
			for (const [key, pending] of awaitingLayout) {
				if (
					panes.has(key) &&
					(!pending.sessionId ||
						pending.sessionId === panes.get(key)?.sessionId)
				) {
					awaitingLayout.delete(key);
					adopted = true;
				}
			}
			for (const key of openedFromLaptop)
				if (!panes.has(key) && !awaitingLayout.has(key))
					openedFromLaptop.delete(key);
			notify();
			if (adopted) changed();
		},
	};
}
