import { displayCommand } from "shared/codex-session/command";
import type {
	CodexItem,
	CodexSessionState,
	CodexTurn,
} from "shared/codex-session/types";

// Group only adjacent work. A steer, an answer to a question, or a final
// response is a boundary even when Codex keeps the same turn ID.
type TranscriptBlock =
	| { kind: "message"; item: CodexItem }
	| { kind: "work"; items: CodexItem[] };

export interface TranscriptTurn {
	id: string;
	blocks: TranscriptBlock[];
	/** The whole turn still owns exactly one review and one live clock. */
	work: CodexItem[];
	timing?: CodexTurn;
	active: boolean;
}

export function transcriptTurns(state?: CodexSessionState): TranscriptTurn[] {
	if (!state) return [];
	const turns = new Map<string, TranscriptTurn>();
	function get(id: string) {
		let turn = turns.get(id);
		if (!turn) {
			turn = {
				id,
				blocks: [],
				work: [],
				timing: state?.turns?.find((t) => t.id === id),
				active: false,
			};
			turns.set(id, turn);
		}
		return turn;
	}
	for (const item of state.items) {
		const turn = get(
			item.turnId ||
				(item.id.startsWith("local-user-") ? "pending" : `history-${item.id}`),
		);
		if (
			item.kind === "user" ||
			(item.kind === "assistant" && item.phase !== "commentary")
		) {
			turn.blocks.push({ kind: "message", item });
			continue;
		}
		if (item.activityType === "reasoning" && !item.text.trim()) continue;
		turn.work.push(item);
		const previous = turn.blocks.at(-1);
		if (previous?.kind === "work") previous.items.push(item);
		else turn.blocks.push({ kind: "work", items: [item] });
	}
	if (state.status === "working") {
		const pending = turns.get("pending");
		const active = pending ?? get(state.turnId || "pending");
		active.active = true;
		active.timing ??= {
			id: active.id,
			status: "inProgress",
			startedAt: state.workingSince,
		};
	}
	return [...turns.values()];
}

/** Describe observable work, without exposing or inventing private reasoning. */
export function activeWorkLabel(turn: TranscriptTurn): string {
	if (
		turn.work.some(
			(item) =>
				item.activityType === "contextCompaction" &&
				item.status === "inProgress",
		)
	)
		return "Compacting";
	const current = turn.work.findLast(
		(item) => item.kind === "activity" && item.status === "inProgress",
	);
	if (current) {
		switch (activityKind(current)) {
			case "commandExecution":
				return "Running commands";
			case "read":
				return "Reading files";
			case "search":
				return "Searching files";
			case "fileChange":
				return "Editing files";
			case "webSearch":
				return "Searching the web";
			case "browser":
				return "Using the browser";
			case "imageView":
				return "Viewing an image";
			case "reasoning":
				return "Thinking";
			default:
				return "Working";
		}
	}
	return turn.blocks.some(
		(block) =>
			block.kind === "message" &&
			block.item.kind === "assistant" &&
			block.item.status === "inProgress",
	)
		? "Writing response"
		: "Thinking";
}

export function activityKind(item: CodexItem) {
	return item.activityType || "tool";
}

export function activityLabel(item: CodexItem, running = false): string {
	switch (activityKind(item)) {
		case "contextCompaction":
			if (running) return "Compacting";
			return item.status === "interrupted" || item.status === "failed"
				? "Context compaction"
				: item.title;
		case "commandExecution":
			return `${running ? "Running" : "Ran"} ${displayCommand(item.command || item.title || "command")}`;
		case "fileChange": {
			const count = item.changes?.length;
			return `${running ? "Editing" : "Edited"} ${count ? `${count} ${count === 1 ? "file" : "files"}` : "files"}`;
		}
		case "webSearch":
			return running ? "Searching the web" : "Searched the web";
		case "browser": {
			const tool = item.tool || "";
			if (tool === "browser_screenshot")
				return running ? "Capturing browser image" : "Viewed a browser image";
			if (tool === "browser_open")
				return `${running ? "Opening" : "Opened"} ${item.url || "browser"}`;
			return `${running ? "Using" : "Used"} browser · ${tool.replace(/^browser_/, "").replaceAll("_", " ")}`;
		}
		case "read":
			return running ? item.title.replace(/^Read /, "Reading ") : item.title;
		case "search":
			return running
				? item.title.replace(/^Searched /, "Searching ")
				: item.title;
		default:
			return item.title || "Tool activity";
	}
}

export function codexActivityType(item: CodexItem) {
	return item.kind === "activity" ? activityKind(item) : undefined;
}

export function formatDuration(ms: number) {
	const seconds = Math.max(0, Math.floor(ms / 1000));
	if (seconds < 60) return `${seconds}s`;
	return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

export function diffStats(changes: CodexItem["changes"]) {
	let added = 0,
		removed = 0;
	for (const change of changes ?? [])
		for (const line of change.diff.split("\n")) {
			if (line.startsWith("+") && !line.startsWith("+++")) added++;
			if (line.startsWith("-") && !line.startsWith("---")) removed++;
		}
	return { added, removed };
}
