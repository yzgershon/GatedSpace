import type { CodexTurnReview } from "shared/codex-session/review";
export interface FilePaneData {
	filePath: string;
	mode: "editor" | "diff" | "preview";
	language?: string;
	viewId?: string;
	forceViewId?: string;
}

export interface TerminalPaneData {
	terminalId: string;
	/** Preset label before the first task has a name; never a manual override. */
	initialTitle?: string;
	/**
	 * Which agent this terminal was launched to run, when it was launched from a
	 * preset that names one. Absent for a plain shell, and absent for every pane
	 * created before this field existed — both correctly render without an
	 * accent, so no migration is needed.
	 *
	 * Recorded at launch rather than sniffed from the running process: the
	 * process can exit, be replaced, or have something else typed over it, and a
	 * colour that changes underneath you is worse than one that states what the
	 * pane was opened for.
	 */
	agentId?: string;
}

// Read-only browser of recent Claude CLI sessions; carries no per-instance
// state (the list is fetched live via the claudeSessions tRPC endpoint).
export type ClaudeSessionsPaneData = Record<string, never>;

/**
 * A tab that has not chosen what it is yet. Carries no state: the launcher
 * reads the workspace's presets from the page and fills itself in by running
 * the ordinary openers, so there is nothing per-instance to remember.
 */
export type LauncherPaneData = Record<string, never>;

// A live VS Code-style Claude Code session (pane kind "session"). Distinct from
// the read-only ClaudeSessionsPaneData list above. Minimal per-instance state —
// the timeline streams from the main-process transport keyed by pane id.
export interface SessionPaneData {
	/** The desktop owns this process even when a linked laptop opened it. */
	linkedLaunch?: boolean;
	/** Last desktop title. Preserve local aliases when the desktop renames a tab. */
	linkedTitle?: string;
	/** Missing on saved Claude panes from earlier versions. */
	provider?: "claude" | "codex" | "gemini";
	/** Optional model override; omit for the CLI default. */
	model?: string;
	/** Resume an existing claude session id instead of starting fresh. */
	resumeSessionId?: string;
	/**
	 * Resume into a copy under a fresh session id, leaving the original session
	 * untouched. Set when opening a session that's already live somewhere else.
	 */
	forkSession?: boolean;
	/**
	 * Working directory override. Set when a session is resumed from the recent
	 * list, where the conversation can belong to a different project than the
	 * workspace the pane opens in. Omit to use the workspace's worktree path.
	 */
	cwd?: string;
}

export interface OllamaPaneData {
	linkedTitle?: string;
	model?: string;
	title?: string;
}

export interface ChatPaneData {
	sessionId: string | null;
	/**
	 * Transient initial launch config for a freshly-opened chat pane.
	 * Cleared by the chat pane on first consume. Set by the V2 workspace
	 * page's useConsumePendingLaunch when a pending chat launch exists.
	 */
	launchConfig?: {
		initialPrompt?: string;
		initialFiles?: Array<{
			data: string;
			mediaType: string;
			filename?: string;
		}>;
		model?: string;
		taskSlug?: string;
	} | null;
}

export interface BrowserPaneData {
	url: string;
	/** Persist agent ownership so previews can be reused after restarting. */
	agentSessionKey?: string;
	/** Changes only on an explicit agent open/select, never on a background refresh. */
	agentRevealId?: string;
	/** A remote browser stays on its host. Never load its URL in a local guest. */
	linkedPreview?: { owner: string; tabId: string };
	pageTitle?: string;
	faviconUrl?: string | null;
	previewMode?: "responsive" | "desktop" | "galaxy-s24";
	previewOrientation?: "portrait" | "landscape";
}

export interface DevtoolsPaneData {
	targetPaneId: string;
	targetTitle: string;
}

export type DiffFocusSide = "deletions" | "additions";

export interface DiffPaneData {
	path: string;
	changeKey?: string;
	collapsedFiles: string[];
	/** Line to scroll to within `path`. `focusTick` bumps on each request
	 *  so repeated clicks of the same line still re-scroll. */
	focusLine?: number;
	focusSide?: DiffFocusSide;
	focusTick?: number;
}

export interface CommentPaneData {
	commentId: string;
	authorLogin: string;
	avatarUrl?: string;
	body: string;
	url?: string;
	path?: string;
	line?: number;
}

export interface CodexReviewPaneData {
	review: CodexTurnReview;
}

export type PaneViewerData =
	| CodexReviewPaneData
	| FilePaneData
	| TerminalPaneData
	| OllamaPaneData
	| ChatPaneData
	| BrowserPaneData
	| DevtoolsPaneData
	| DiffPaneData
	| CommentPaneData
	| ClaudeSessionsPaneData
	| LauncherPaneData
	| SessionPaneData;
