/**
 * Native Gemini CLI session state, shared by the main-process manager and the
 * renderer pane. The manager talks to `agy acp` (Agent Client Protocol);
 * everything here is derived from that process's own messages.
 */

export type GeminiSessionStatus =
	| "starting"
	| "auth-required"
	| "signing-in"
	| "idle"
	| "working"
	/** The agent asked permission for a tool and is waiting on the user. */
	| "attention"
	/** No process: it exited, failed to start, or was closed. */
	| "offline";

export interface GeminiPermissionOption {
	optionId: string;
	name: string;
	/** ACP kind: allow_once, allow_always, reject_once or reject_always. */
	kind: string;
}

export interface GeminiPermissionRequest {
	/** JSON-RPC request id, as a string. Answers must name it. */
	id: string;
	title: string;
	toolKind?: string;
	/** A file path or the agent's explanation, when it sent one. */
	detail?: string;
	options: GeminiPermissionOption[];
}

export interface GeminiImage {
	name: string;
	mediaType: string;
	data: string;
	thumbnail?: string;
}

export interface GeminiConfigOption {
	/** Older saved snapshots have only the ACP option ID. */
	kind?: "model" | "effort";
	id: string;
	name: string;
	currentValue: string;
	options: Array<{ value: string; name: string }>;
}

export type GeminiItem = (
	| {
			kind: "user";
			id: string;
			text: string;
			turnId?: string;
			images?: Array<{ name: string; source?: string }>;
	  }
	| { kind: "assistant"; id: string; text: string; turnId?: string }
	| { kind: "thought"; id: string; text: string; turnId?: string }
	| {
			kind: "tool";
			id: string;
			title: string;
			status: string;
			toolKind?: string;
			turnId?: string;
	  }
	| { kind: "notice"; id: string; text: string; tone: "info" | "error" }
) & { at?: number };

export interface GeminiTurn {
	id: string;
	startedAt?: number;
	status: "running" | "completed" | "cancelled" | "failed";
	/** ACP stop reason when the agent finished: end_turn, max_tokens, refusal… */
	stopReason?: string;
	error?: string;
}

export interface GeminiSessionSnapshot {
	key: string;
	/** ACP session id. Null until the process has opened a session. */
	sessionId: string | null;
	cwd: string;
	workspaceId?: string;
	title: string;
	status: GeminiSessionStatus;
	/** Approval mode the CLI reported. Flock and the pane never change it. */
	mode?: { id: string; name: string };
	model?: string;
	controls?: GeminiConfigOption[];
	setup?: "install";
	supportsImages?: boolean;
	items: GeminiItem[];
	turns: GeminiTurn[];
	/** Oldest unanswered permission request, if any. */
	permission?: GeminiPermissionRequest;
	error?: string;
}
