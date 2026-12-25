import type {
	ContextMenuActionConfig,
	PaneRegistry,
	RendererContext,
	WorkspaceStore,
} from "@superset/panes";
import { alert } from "@superset/ui/atoms/Alert";
import { toast } from "@superset/ui/sonner";
import { cn } from "@superset/ui/utils";
import { workspaceTrpc } from "@superset/workspace-client";
import {
	Bug,
	Circle,
	GitCompareArrows,
	Globe,
	History,
	MessageSquare,
} from "lucide-react";
import { useCallback, useMemo } from "react";
import { LuClipboard, LuClipboardCopy, LuEraser, LuPlus } from "react-icons/lu";
import { SiOllama } from "react-icons/si";
import { CodexAccount } from "renderer/components/CodexSession/components/CodexAccount/CodexAccount";
import { CodexContext } from "renderer/components/CodexSession/components/CodexContext/CodexContext";
import { disposeGeminiSession } from "renderer/components/GeminiSession";
import {
	geminiTitle,
	subscribeGeminiTitle,
} from "renderer/components/GeminiSession/pane-state";
import { LiveCodeButton } from "renderer/components/LiveCode/LiveCodeButton";
import { LiveCodeLayout } from "renderer/components/LiveCode/LiveCodeLayout";
import { forgetLiveCode } from "renderer/components/LiveCode/live-code-state";
import {
	disposeOllamaPane,
	OllamaSession,
} from "renderer/components/OllamaSession/OllamaSession";
import { useHotkeyDisplay } from "renderer/hotkeys";
import { agentAccent } from "renderer/lib/agent-accent";
import {
	disposeCodexSession,
	getCodexSession,
	subscribeCodexSession,
} from "renderer/lib/codex-session/store";
import { FileIcon } from "renderer/lib/fileIcons";
import { ContinuationBoundary } from "renderer/lib/linked-devices/ContinuationBoundary";
import { LinkedPaneGate } from "renderer/lib/linked-devices/LinkedPaneGate";
import { LinkedPreviewPane } from "renderer/lib/linked-devices/LinkedPreviewPane";
import { optionsForPane } from "renderer/lib/linked-devices/move-actions";
import { getBaseName } from "renderer/lib/pathBasename";
import { renameSessionPane } from "renderer/lib/session-names";
import { registerTerminalName } from "renderer/lib/terminal/session-naming";
import { consumeTerminalBackgroundIntent } from "renderer/lib/terminal/terminal-background-intents";
import { terminalRuntimeRegistry } from "renderer/lib/terminal/terminal-runtime-registry";
import { useWorkspace } from "renderer/routes/_authenticated/_dashboard/v2-workspace/providers/WorkspaceProvider";
import { useCollections } from "renderer/routes/_authenticated/providers/CollectionsProvider";
import type { PaneLaunchTarget } from "renderer/stores/tabs/preset-launch";
import { getV2NotificationSourcesForPane } from "renderer/stores/v2-notifications";
import type { CodexTurnReview } from "shared/codex-session/review";
import type { StoreApi } from "zustand/vanilla";
import { V2NotificationStatusIndicator } from "../../components/V2NotificationStatusIndicator";
import {
	getDocument,
	useSharedFileDocument,
} from "../../state/fileDocumentStore";
import type {
	BrowserPaneData,
	CommentPaneData,
	DevtoolsPaneData,
	FilePaneData,
	OllamaPaneData,
	PaneViewerData,
	SessionPaneData,
	TerminalPaneData,
} from "../../types";
import type { TerminalLauncher } from "../useV2TerminalLauncher";
import { BrowserPane, BrowserPaneToolbar } from "./components/BrowserPane";
import {
	ClaudeSessionPane,
	disposeSession,
	getSessionTitle,
	SessionAccountChip,
	SessionContextChip,
	SessionFolderChip,
	SessionPaneIcon,
	SessionStatusDot,
	subscribeSession,
} from "./components/ClaudeSessionPane";
import {
	type ClaudeSessionResumeRequest,
	ClaudeSessionsPane,
} from "./components/ClaudeSessionsPane";
import { CodexSessionPane } from "./components/CodexSessionPane/CodexSessionPane";
import { CommentPane } from "./components/CommentPane";
import { CommentPaneHeaderExtras } from "./components/CommentPane/components/CommentPaneHeaderExtras";
import { CommentPaneTitle } from "./components/CommentPane/components/CommentPaneTitle";
import { DiffPane } from "./components/DiffPane";
import { DiffPaneHeaderExtras } from "./components/DiffPane/components/DiffPaneHeaderExtras";
import { FilePane } from "./components/FilePane";
import { FilePaneHeaderExtras } from "./components/FilePane/components/FilePaneHeaderExtras";
import { GeminiSessionPane } from "./components/GeminiSessionPane";
import {
	LauncherPane,
	type NewTabPaneActions,
} from "./components/LauncherPane";
import { TerminalPane } from "./components/TerminalPane";
import { TerminalPaneIcon } from "./components/TerminalPane/components/TerminalPaneIcon";
import { TerminalSessionDropdown } from "./components/TerminalPane/components/TerminalSessionDropdown";

function getFileName(filePath: string): string {
	return getBaseName(filePath);
}

function FilePaneTabTitle({
	filePath,
	isActive,
	pinned,
	workspaceId,
}: {
	filePath: string;
	isActive: boolean;
	pinned: boolean;
	workspaceId: string;
}) {
	const document = useSharedFileDocument({
		workspaceId,
		absolutePath: filePath,
	});
	const name = getFileName(filePath);
	return (
		<div
			className={cn(
				"flex min-w-0 items-center gap-1.5 text-xs transition-colors duration-150",
				isActive ? "text-foreground" : "text-muted-foreground",
			)}
			title={filePath}
		>
			<FileIcon fileName={name} className="size-3.5 shrink-0" />
			<span className={cn("min-w-0 truncate", !pinned && "italic")}>
				{name}
			</span>
			{document.dirty && (
				<Circle className="size-2 shrink-0 fill-current text-muted-foreground" />
			)}
		</div>
	);
}

const MOD_KEY = navigator.platform.toLowerCase().includes("mac")
	? "⌘"
	: "Ctrl+";

interface UsePaneRegistryOptions {
	onOpenFile: (path: string, openInNewTab?: boolean) => void;
	onRevealPath: (path: string) => void;
	launcher: TerminalLauncher;
	store: StoreApi<WorkspaceStore<PaneViewerData>>;
	/**
	 * What an undecided tab can turn into.
	 *
	 * A REF because the page builds this registry before it builds the openers,
	 * so there is nothing to pass by value at that point. Read inside
	 * `renderPane`, which runs long after the page body has finished.
	 */
	workspaceCwd?: string;
	onReviewChanges?: (review: CodexTurnReview) => void;
	newTabActionsRef?: React.RefObject<
		((target: PaneLaunchTarget) => NewTabPaneActions) | null
	>;
}

export function usePaneRegistry({
	onOpenFile,
	onRevealPath,
	launcher,
	store,
	newTabActionsRef,
	workspaceCwd,
	onReviewChanges,
}: UsePaneRegistryOptions): PaneRegistry<PaneViewerData> {
	const { workspace, isLocal } = useWorkspace();
	const workspaceId = workspace.id;
	const hostId = workspace.hostId;
	const remote = !isLocal;
	const runAgent = workspaceTrpc.agents.run.useMutation();
	const resumeAgent = workspaceTrpc.agents.resume.useMutation();
	const collections = useCollections();
	const clearShortcut = useHotkeyDisplay("CLEAR_TERMINAL").text;
	const workspaceTrpcUtils = workspaceTrpc.useUtils();
	// onAfterClose-driven kill: silent on both success and failure, since
	// the user's intent was already expressed by closing the pane.
	const { mutate: killTerminalSessionSilently } =
		workspaceTrpc.terminal.killSession.useMutation({
			onSuccess: () => {
				void workspaceTrpcUtils.terminal.listSessions.invalidate({
					workspaceId,
				});
			},
			onError: (error) => {
				console.warn("Failed to kill removed terminal session", {
					workspaceId,
					error,
				});
			},
		});
	const clearWorkspaceRunTerminal = useMemo(
		() => (terminalId: string) => {
			if (!collections.v2WorkspaceLocalState.get(workspaceId)) return;
			collections.v2WorkspaceLocalState.update(workspaceId, (draft) => {
				if (!draft.workspaceRunTerminals?.[terminalId]) return;
				delete draft.workspaceRunTerminals[terminalId];
			});
		},
		[collections.v2WorkspaceLocalState, workspaceId],
	);

	const createNewAgentSession = useCallback(
		async (input: {
			configId: string;
			placement: "split-pane" | "new-tab";
			prompt: string;
		}): Promise<{ terminalId: string } | null> => {
			try {
				// Host pipeline bakes the prompt into the initialCommand using the
				// agent's argv/stdin transport — no follow-up writeInput needed,
				// no bind-wait race vs. the launching shell.
				const result = await runAgent.mutateAsync({
					workspaceId,
					agent: input.configId,
					prompt: input.prompt,
				});
				if (result.kind !== "terminal") {
					toast.error("Selected agent isn't a terminal agent");
					return null;
				}
				const terminalId = result.sessionId;
				await registerTerminalName(terminalId, undefined, input.prompt, false);
				const state = store.getState();
				const pane = {
					kind: "terminal" as const,

					// `agents.run` reports a session and a label but not which agent
					// produced them, so the config id is the best identifier available
					// here. For a built-in it IS the agent id; for a user-defined agent
					// it won't match and `agentAccent` returns undefined, which is the
					// same neutral header this pane had before.
					data: {
						terminalId,
						agentId: input.configId,
						initialTitle: result.label,
					} as TerminalPaneData,
				};
				if (input.placement === "split-pane" && state.activeTabId) {
					state.addPane({ tabId: state.activeTabId, pane });
				} else {
					state.addTab({ panes: [pane] });
				}
				return { terminalId };
			} catch (error) {
				const description =
					error instanceof Error ? error.message : "Unknown error";
				toast.error("Couldn't start agent session", { description });
				return null;
			}
		},
		[runAgent, store, workspaceId],
	);

	// Resume a Claude/Codex CLI session in a fresh terminal pane. The host
	// composes the actual command from the configured launch row (custom
	// launch wrappers included) — the renderer never assembles agent CLI
	// invocations, so resume can't drift from the normal launch path.
	const resumeAgentSession = useCallback(
		async (request: ClaudeSessionResumeRequest) => {
			// Claude sessions open in the session pane, which renders the stored
			// transcript and reattaches to the conversation. A fork opens the same
			// pane with --fork-session, so the original keeps its own transcript.
			if (request.provider === "claude" || request.provider === "codex") {
				const state = store.getState();
				const pane = {
					kind: "session" as const,
					titleOverride: request.title,
					data: {
						provider: request.provider,
						resumeSessionId: request.sessionId,
						...(request.mode === "fork" ? { forkSession: true } : {}),
						...(request.cwd ? { cwd: request.cwd } : {}),
					} as SessionPaneData,
				};
				if (state.activeTabId) {
					state.addPane({ tabId: state.activeTabId, pane });
				} else {
					state.addTab({ panes: [pane] });
				}
				return;
			}
			try {
				const result = await resumeAgent.mutateAsync({
					workspaceId,
					agent: request.provider,
					agentSessionId: request.sessionId,
					...(request.cwd ? { cwd: request.cwd } : {}),
					...(request.mode ? { mode: request.mode } : {}),
				});
				const terminalId = result.sessionId;
				const state = store.getState();
				const pane = {
					kind: "terminal" as const,
					titleOverride: request.title,
					// A resumed session is the same agent it was before, so the pane it
					// reopens in should look the same as the one it left.
					data: {
						terminalId,
						agentId: request.provider,
					} as TerminalPaneData,
				};
				if (state.activeTabId) {
					state.addPane({ tabId: state.activeTabId, pane });
				} else {
					state.addTab({ panes: [pane] });
				}
			} catch (error) {
				const description =
					error instanceof Error ? error.message : "Unknown error";
				toast.error("Couldn't resume session", { description });
			}
		},
		[resumeAgent, store, workspaceId],
	);

	/*
	 * Reading `newTabActionsRef.current` is the POINT of the ref.
	 *
	 * Listing it as a dependency would rebuild the whole registry — and so
	 * remount every pane in the workspace — each time one of the openers changed
	 * identity, which is the exact cost the ref exists to avoid. The read
	 * happens inside `renderPane`, long after this memo has run.
	 */
	// biome-ignore lint/correctness/useExhaustiveDependencies: the ref is read at render time, on purpose
	return useMemo<PaneRegistry<PaneViewerData>>(
		() => ({
			/*
			 * A tab that has not chosen yet. `+` creates one of these, and picking
			 * anything from it runs the ordinary opener against the ACTIVE tab and
			 * then closes this pane — so the tab ends up holding the thing you
			 * picked rather than a second tab appearing beside it.
			 */
			"new-tab": {
				getIcon: () => <LuPlus className="size-3.5" />,
				getTabIcon: () => <LuPlus className="size-3.5" />,
				getTitle: () => "New tab",
				renderPane: (ctx: RendererContext<PaneViewerData>) => {
					const actions = newTabActionsRef?.current?.({
						tabId: ctx.tab.id,
						paneId: ctx.pane.id,
					});
					if (!actions) return null;
					return (
						<LauncherPane
							{...actions}
							onDone={() => {
								void ctx.actions.close();
							}}
						/>
					);
				},
			},
			// A layout restored from Windows remains closable on Mac. The
			// renderer build folds process.platform before bundling the pane.
			ollama:
				process.platform === "darwin"
					? {
							getIcon: () => <MessageSquare className="size-4" />,
							getTitle: () => "Unavailable session",
							renderPane: () => (
								<p className="p-4 text-muted-foreground">
									This session is available on Windows. You can close this pane.
								</p>
							),
						}
					: {
							compactHeader: { keepActions: ["close"] },
							contextMenuActions: (ctx, defaults) => [
								...optionsForPane(
									ctx.pane.id,
									ctx.pane.titleOverride || "Ollama",
								),
								...defaults,
							],
							onRename: renameSessionPane,
							getIcon: (ctx) => (
								<span className="flex items-center gap-1.5">
									<SessionStatusDot paneId={ctx.pane.id} />
									<SiOllama className="size-4" title="Ollama" />
								</span>
							),
							getTabIcon: () => <SiOllama className="size-4" title="Ollama" />,
							getTitle: (pane) => {
								const data = pane.data as OllamaPaneData;
								return data.linkedTitle?.trim() || data.title || "Ollama";
							},
							renderPane: (ctx) => {
								const content = (
									<OllamaSession
										key={ctx.pane.id}
										paneId={ctx.pane.id}
										data={ctx.pane.data as OllamaPaneData}
										onUpdate={(patch) => {
											const current = store
												.getState()
												.getPane(ctx.pane.id)?.pane;
											if (current?.kind === "ollama")
												ctx.actions.updateData({ ...current.data, ...patch });
										}}
									/>
								);
								return (
									<ContinuationBoundary paneId={ctx.pane.id}>
										{remote || ctx.pane.id.startsWith("linked_") ? (
											<LinkedPaneGate
												paneId={ctx.pane.id}
												workspaceId={workspaceId}
												hostId={hostId}
												provider="ollama"
											>
												{content}
											</LinkedPaneGate>
										) : (
											content
										)}
									</ContinuationBoundary>
								);
							},
							onAfterClose: (pane) => disposeOllamaPane(pane.id),
						},
			"claude-sessions": {
				getIcon: () => <History className="size-3.5" />,
				getTabIcon: () => <History className="size-3.5" />,
				getTitle: () => "Sessions",
				renderPane: () =>
					remote ? (
						<p className="p-6 text-sm text-muted-foreground">
							Choose a session from the desktop toolbar.
						</p>
					) : (
						<ClaudeSessionsPane onResume={resumeAgentSession} />
					),
			},
			/*
			 * The working directory, in the pane's own header.
			 *
			 * It used to live in a second row under the header along with the
			 * account, two usage meters, a reset time and a cost — a strip that
			 * repeated over every pane. The folder is the one part of it that is
			 * per-pane and worth a glance, so it comes up into the title row and
			 * the rest is gone.
			 */
			// Live VS Code-style Claude Code session (pane kind "session").
			session: {
				compactHeader: { keepActions: ["close"] },
				renderHeaderExtras: (ctx) =>
					remote ||
					(ctx.pane.data as SessionPaneData).provider === "gemini" ? null : (
						<LiveCodeButton context={ctx} />
					),
				onRename: renameSessionPane,
				/*
				 * Status dot, THEN the agent mark — the reference's order, and the
				 * order that survives a four-up grid: the dot is what you scan, so
				 * it goes at the edge where every pane's dot lines up.
				 *
				 * Ridden in on `getIcon` rather than as a new registry hook. The
				 * leading slot already exists and is already `shrink-0`; a
				 * `renderHeaderLead` would be a second way to say the same thing,
				 * for one caller.
				 */
				getIcon: (ctx: RendererContext<PaneViewerData>) => (
					// A flex wrapper, because the header drops `icon` into a single
					// `shrink-0` span with no gap of its own — two children in a
					// fragment would render touching.
					<span className="flex items-center gap-1.5">
						<SessionStatusDot paneId={ctx.pane.id} />
						<SessionPaneIcon
							agentId={(ctx.pane.data as SessionPaneData).provider}
						/>
					</span>
				),
				getTabIcon: (pane) => (
					<SessionPaneIcon agentId={(pane.data as SessionPaneData).provider} />
				),
				getTitle: (pane) => {
					const data = pane.data as SessionPaneData;
					return (
						data.linkedTitle?.trim() ||
						(data.provider === "codex"
							? "Codex"
							: data.provider === "gemini"
								? "Gemini"
								: "Claude")
					);
				},
				/*
				 * Where the session is, and how full it is — the two things the
				 * deleted meta strip carried that are per-pane and worth a glance
				 * with four agents running at once.
				 */
				renderHeaderLead: (ctx) =>
					remote ? null : (
						<SessionFolderChip
							paneId={ctx.pane.id}
							fallbackCwd={
								(ctx.pane.data as SessionPaneData).cwd ?? workspaceCwd
							}
						/>
					),
				renderMenuHeader: (ctx) =>
					remote ||
					(ctx.pane.data as SessionPaneData).provider === "gemini" ? null : (
							ctx.pane.data as SessionPaneData
						).provider === "codex" ? (
						<CodexAccount paneId={ctx.pane.id} />
					) : (
						<SessionAccountChip paneId={ctx.pane.id} />
					),
				/*
				 * The context readout is CENTRED rather than tucked at the right.
				 *
				 * It is the one number in the header you scan across several panes
				 * at once — "which of these is nearly full" — and a value that moves
				 * with the length of the title beside it cannot be scanned. Centred,
				 * the four readings line up.
				 */
				renderHeaderCenter: (ctx: RendererContext<PaneViewerData>) =>
					(ctx.pane.data as SessionPaneData).provider === "gemini" ? null : (
							ctx.pane.data as SessionPaneData
						).provider === "codex" ? (
						<CodexContext paneId={ctx.pane.id} />
					) : (
						<SessionContextChip paneId={ctx.pane.id} />
					),
				// Native session data records its provider; older panes default to Claude.
				getAccent: (ctx) =>
					agentAccent((ctx.pane.data as SessionPaneData).provider ?? "claude"),
				// Label the tab with what the session is about — several open
				// sessions all reading "Claude" tells you nothing.
				titleSource: (pane) => ({
					subscribe: (callback) =>
						(pane.data as SessionPaneData).provider === "gemini"
							? subscribeGeminiTitle(pane.id, callback)
							: (pane.data as SessionPaneData).provider === "codex"
								? subscribeCodexSession(pane.id, callback)
								: subscribeSession(pane.id, callback),
					getSnapshot: () =>
						(pane.data as SessionPaneData).provider === "gemini"
							? geminiTitle(pane.id)
							: (pane.data as SessionPaneData).provider === "codex"
								? (getCodexSession(pane.id)?.title ?? "Codex")
								: getSessionTitle(pane.id),
				}),
				renderPane: (ctx: RendererContext<PaneViewerData>) => {
					const data = ctx.pane.data as SessionPaneData;
					const linked = remote || ctx.pane.id.startsWith("linked_");
					const gate = (content: React.ReactNode) =>
						linked ? (
							<LinkedPaneGate
								paneId={ctx.pane.id}
								workspaceId={workspaceId}
								hostId={hostId}
								provider={data.provider ?? "claude"}
							>
								{content}
							</LinkedPaneGate>
						) : (
							content
						);
					// Gemini owns its account and model controls via Antigravity ACP.
					if (data.provider === "gemini")
						return gate(
							<GeminiSessionPane
								paneId={ctx.pane.id}
								workspaceId={workspaceId}
								isActive={ctx.isActive}
								resumeSessionId={data.resumeSessionId}
								cwdOverride={data.cwd}
								onSessionId={(sessionId) => {
									if (sessionId !== data.resumeSessionId)
										ctx.actions.updateData({
											...data,
											resumeSessionId: sessionId,
										});
								}}
							/>,
						);
					const SessionComponent =
						data.provider === "codex" ? CodexSessionPane : ClaudeSessionPane;
					const content = (
						<SessionComponent
							paneId={ctx.pane.id}
							{...(data.linkedLaunch && data.provider !== "codex"
								? { linkedLaunch: true }
								: {})}
							workspaceId={workspaceId}
							// Drives the header's compact mode. With panes side by side
							// there is no room for reset times and cost, and crowding them
							// is what made the strip overlap the folder name.
							paneCount={Object.keys(ctx.tab.panes).length}
							// Only the focused pane shows the keyboard hint strip.
							isActive={ctx.isActive}
							model={data.model}
							resumeSessionId={data.resumeSessionId}
							{...(data.provider === "codex" && !linked
								? { onReviewChanges }
								: {})}
							forkSession={data.forkSession}
							cwdOverride={data.cwd}
							// Persisted on the pane so a restored layout resumes the real
							// conversation instead of opening a blank session.
							onSessionId={(sessionId) =>
								// A fork has its own id now, so drop the flag — reopening
								// this pane later must resume it, not fork it again.
								ctx.actions.updateData({
									...data,
									resumeSessionId: sessionId,
									forkSession: undefined,
								})
							}
						/>
					);
					return (
						<ContinuationBoundary paneId={ctx.pane.id}>
							{linked ? (
								gate(content)
							) : (
								<LiveCodeLayout
									paneId={ctx.pane.id}
									workspaceId={workspaceId}
									provider={data.provider === "codex" ? "codex" : "claude"}
									cwd={data.cwd ?? workspaceCwd}
								>
									{content}
								</LiveCodeLayout>
							)}
						</ContinuationBoundary>
					);
				},
				contextMenuActions: (ctx, defaults) => [
					...optionsForPane(
						ctx.pane.id,
						ctx.pane.titleOverride ||
							ctx.tab.titleOverride ||
							(ctx.pane.data as SessionPaneData).provider ||
							"Claude",
					),
					...defaults.map((d) =>
						d.key === "close-pane"
							? { ...d, label: "Close Session" }
							: d.key === "rename-pane"
								? { ...d, label: "Rename Session" }
								: d,
					),
				],
				// A session deliberately outlives an unmount (tab switches keep the
				// process alive); closing the pane is the one thing that kills it.
				onAfterClose: (pane) => {
					forgetLiveCode(pane.id);
					const provider = (pane.data as SessionPaneData).provider;
					return provider === "codex"
						? disposeCodexSession(pane.id)
						: provider === "gemini"
							? disposeGeminiSession(pane.id)
							: disposeSession(pane.id);
				},
			},
			file: {
				getIcon: (ctx: RendererContext<PaneViewerData>) => {
					const data = ctx.pane.data as FilePaneData;
					const name = getFileName(data.filePath);
					return <FileIcon fileName={name} className="size-4" />;
				},
				// size-3.5 rather than the header's size-4: the tab badge sits on the
				// icon's corner, and every other tab icon is 3.5.
				getTabIcon: (pane) => (
					<FileIcon
						className="size-3.5"
						fileName={getFileName((pane.data as FilePaneData).filePath)}
					/>
				),
				getTitle: (pane) => getFileName((pane.data as FilePaneData).filePath),
				renderTitle: (ctx: RendererContext<PaneViewerData>) => {
					const data = ctx.pane.data as FilePaneData;
					return (
						<FilePaneTabTitle
							filePath={data.filePath}
							isActive={ctx.isActive}
							pinned={Boolean(ctx.pane.pinned)}
							workspaceId={workspaceId}
						/>
					);
				},
				renderPane: (ctx: RendererContext<PaneViewerData>) => (
					<FilePane context={ctx} workspaceId={workspaceId} />
				),
				renderHeaderExtras: (ctx: RendererContext<PaneViewerData>) => (
					<FilePaneHeaderExtras context={ctx} workspaceId={workspaceId} />
				),
				onHeaderClick: (ctx: RendererContext<PaneViewerData>) =>
					ctx.actions.pin(),
				onBeforeClose: (pane) => {
					const data = pane.data as FilePaneData;
					const doc = getDocument(workspaceId, data.filePath);
					if (!doc?.dirty) return true;
					const name = getFileName(data.filePath);
					return new Promise<boolean>((resolve) => {
						alert({
							title: `Do you want to save the changes you made to ${name}?`,
							description: "Your changes will be lost if you don't save them.",
							actions: [
								{
									label: "Save",
									onClick: async () => {
										const doc = getDocument(workspaceId, data.filePath);
										if (!doc) {
											resolve(true);
											return;
										}
										const result = await doc.save();
										// Only proceed to close if the save succeeded; otherwise
										// leave the pane open so the user can see the conflict /
										// error state and retry.
										resolve(result.status === "saved" && !doc.dirty);
									},
								},
								{
									label: "Don't Save",
									variant: "secondary",
									onClick: async () => {
										const doc = getDocument(workspaceId, data.filePath);
										if (doc) await doc.reload();
										resolve(true);
									},
								},
								{
									label: "Cancel",
									variant: "ghost",
									onClick: () => resolve(false),
								},
							],
						});
					});
				},
				contextMenuActions: (_ctx, defaults) =>
					defaults.map((d) =>
						d.key === "close-pane" ? { ...d, label: "Close File" } : d,
					),
			},
			diff: {
				getIcon: () => <GitCompareArrows className="size-3.5" />,
				getTabIcon: () => <GitCompareArrows className="size-3.5" />,
				getTitle: () => "Changes",
				renderPane: (ctx: RendererContext<PaneViewerData>) => (
					<DiffPane
						context={ctx}
						workspaceId={workspaceId}
						onOpenFile={onOpenFile}
						onCreateNewAgentSession={createNewAgentSession}
					/>
				),
				renderHeaderExtras: () => <DiffPaneHeaderExtras />,
				contextMenuActions: (_ctx, defaults) =>
					defaults.map((d) =>
						d.key === "close-pane" ? { ...d, label: "Close Diff" } : d,
					),
			},
			terminal: {
				onRename: renameSessionPane,
				getIcon: (ctx) => {
					const { terminalId, agentId } = ctx.pane.data as TerminalPaneData;
					return (
						<TerminalPaneIcon
							workspaceId={workspaceId}
							terminalId={terminalId}
							agentId={agentId}
							showAgent
						/>
					);
				},
				getTabIcon: (pane) => (
					<TerminalPaneIcon
						terminalId={(pane.data as TerminalPaneData).terminalId}
						workspaceId={workspaceId}
					/>
				),
				getTitle: (pane) =>
					(pane.data as TerminalPaneData).initialTitle ?? "Terminal",
				getAccent: (ctx) =>
					agentAccent((ctx.pane.data as TerminalPaneData).agentId),
				titleSource: (pane) => {
					const { terminalId } = pane.data as TerminalPaneData;
					const instanceId = pane.id;
					return {
						subscribe: (callback) =>
							terminalRuntimeRegistry.onTitleChange(
								terminalId,
								callback,
								instanceId,
							),
						getSnapshot: () =>
							terminalRuntimeRegistry
								.getTitle(terminalId, instanceId)
								?.trim() || undefined,
					};
				},
				onAfterClose: (pane) => {
					const { terminalId } = pane.data as TerminalPaneData;
					if (consumeTerminalBackgroundIntent(terminalId)) {
						terminalRuntimeRegistry.release(terminalId);
						return;
					}
					clearWorkspaceRunTerminal(terminalId);
					terminalRuntimeRegistry.dispose(terminalId);
					killTerminalSessionSilently({ terminalId, workspaceId });
				},
				renderHeaderLead: (ctx) =>
					remote ? null : (
						<SessionFolderChip
							paneId={ctx.pane.id}
							fallbackCwd={workspaceCwd}
						/>
					),
				renderTitle: (ctx: RendererContext<PaneViewerData>) => (
					<div className="flex min-w-0 items-center gap-1.5">
						<TerminalSessionDropdown
							context={ctx}
							launcher={launcher}
							workspaceId={workspaceId}
						/>
						<V2NotificationStatusIndicator
							sources={getV2NotificationSourcesForPane(ctx.pane)}
						/>
					</div>
				),
				renderPane: (ctx: RendererContext<PaneViewerData>) => (
					<TerminalPane
						ctx={ctx}
						workspaceId={workspaceId}
						onOpenFile={onOpenFile}
						onRevealPath={onRevealPath}
					/>
				),
				contextMenuActions: (_ctx, defaults) => {
					const terminalActions: ContextMenuActionConfig<PaneViewerData>[] = [
						{
							key: "copy",
							label: "Copy",
							icon: <LuClipboardCopy />,
							shortcut: `${MOD_KEY}C`,
							disabled: (ctx) => {
								const { terminalId } = ctx.pane.data as TerminalPaneData;
								return !terminalRuntimeRegistry.getSelection(
									terminalId,
									ctx.pane.id,
								);
							},
							onSelect: (ctx) => {
								const { terminalId } = ctx.pane.data as TerminalPaneData;
								const text = terminalRuntimeRegistry.getSelection(
									terminalId,
									ctx.pane.id,
								);
								if (text) navigator.clipboard.writeText(text);
							},
						},
						{
							key: "paste",
							label: "Paste",
							icon: <LuClipboard />,
							shortcut: `${MOD_KEY}V`,
							onSelect: async (ctx) => {
								const { terminalId } = ctx.pane.data as TerminalPaneData;
								try {
									const text = await navigator.clipboard.readText();
									if (text) {
										terminalRuntimeRegistry.paste(
											terminalId,
											text,
											ctx.pane.id,
										);
									}
								} catch {
									// Clipboard access denied
								}
							},
						},
						{ key: "sep-terminal-clipboard", type: "separator" },
						{
							key: "clear-terminal",
							label: "Clear Terminal",
							icon: <LuEraser />,
							shortcut:
								clearShortcut !== "Unassigned" ? clearShortcut : undefined,
							onSelect: (ctx) => {
								const { terminalId } = ctx.pane.data as TerminalPaneData;
								terminalRuntimeRegistry.clear(terminalId, ctx.pane.id);
							},
						},
						{ key: "sep-terminal-defaults", type: "separator" },
					];

					const modifiedDefaults = defaults.map((d) =>
						d.key === "close-pane" ? { ...d, label: "Close Terminal" } : d,
					);

					return [...terminalActions, ...modifiedDefaults];
				},
			},
			browser: {
				getIcon: () => <Globe className="size-3.5" />,
				getTabIcon: () => <Globe className="size-3.5" />,
				getTitle: (pane) => {
					const data = pane.data as BrowserPaneData;
					if (data.pageTitle) return data.pageTitle;
					if (data.url && data.url !== "about:blank") {
						try {
							return new URL(data.url).host;
						} catch {}
					}
					return "Browser";
				},
				renderPane: (ctx: RendererContext<PaneViewerData>) => {
					const remote = (ctx.pane.data as BrowserPaneData).linkedPreview;
					return remote ? (
						<LinkedPreviewPane {...remote} paneId={ctx.pane.id} />
					) : (
						<BrowserPane ctx={ctx} />
					);
				},
				renderToolbar: (ctx: RendererContext<PaneViewerData>) =>
					(ctx.pane.data as BrowserPaneData).linkedPreview ? (
						<div
							className="flex h-full min-w-0 flex-1 items-center"
							id={`linked-controls-${ctx.pane.id}`}
						/>
					) : (
						<BrowserPaneToolbar ctx={ctx} />
					),
				// Destruction handled by useGlobalBrowserLifecycle for now.
				contextMenuActions: (_ctx, defaults) =>
					defaults.map((d) =>
						d.key === "close-pane" ? { ...d, label: "Close Browser" } : d,
					),
			},
			comment: {
				getIcon: (ctx: RendererContext<PaneViewerData>) => {
					const data = ctx.pane.data as CommentPaneData;
					if (!data.avatarUrl) {
						return <MessageSquare className="size-3.5" />;
					}
					return (
						<img
							src={data.avatarUrl}
							alt=""
							className="size-3.5 rounded-full"
						/>
					);
				},
				getTabIcon: (pane) => {
					const data = pane.data as CommentPaneData;
					if (!data.avatarUrl) return <MessageSquare className="size-3.5" />;
					return (
						<img
							alt=""
							className="size-3.5 rounded-full"
							src={data.avatarUrl}
						/>
					);
				},
				getTitle: (pane) => {
					const data = pane.data as CommentPaneData;
					return data.authorLogin;
				},
				renderTitle: (ctx: RendererContext<PaneViewerData>) => (
					<CommentPaneTitle context={ctx} />
				),
				renderPane: (ctx: RendererContext<PaneViewerData>) => (
					<CommentPane context={ctx} />
				),
				renderHeaderExtras: (ctx: RendererContext<PaneViewerData>) => (
					<CommentPaneHeaderExtras context={ctx} />
				),
				contextMenuActions: (_ctx, defaults) =>
					defaults.map((d) =>
						d.key === "close-pane" ? { ...d, label: "Close Comment" } : d,
					),
			},
			devtools: {
				getTabIcon: () => <Bug className="size-3.5" />,
				getTitle: () => "DevTools",
				renderPane: (ctx: RendererContext<PaneViewerData>) => {
					const data = ctx.pane.data as DevtoolsPaneData;
					return (
						<div className="flex h-full items-center justify-center text-sm text-muted-foreground">
							Inspecting {data.targetTitle}
						</div>
					);
				},
			},
		}),
		[
			workspaceCwd,
			hostId,
			remote,
			workspaceId,
			clearWorkspaceRunTerminal,
			clearShortcut,
			killTerminalSessionSilently,
			launcher,
			onOpenFile,
			onRevealPath,
			createNewAgentSession,
			resumeAgentSession,
			onReviewChanges,
		],
	);
}
