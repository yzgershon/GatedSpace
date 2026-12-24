import type { ClaudeStreamEvent } from "./claude-session/events";

/** Process preferences are not chat entries and must never enter the transcript. */
export interface LinkedClaudeMode {
	type: "linked_mode";
	mode: NonNullable<LinkedClaudeReplay["mode"]>;
}

export interface LinkedClaudeReplay {
	type: "linked_replay";
	past: ClaudeStreamEvent[];
	live: ClaudeStreamEvent[];
	costUsd: number;
	mode?: "manual" | "acceptEdits" | "plan" | "bypassPermissions";
	effort?: string;
}

// Disk also contains turns that are in this process's buffer. Stored prompts
// have Claude UUIDs, but prompts in the buffer have local IDs, so cut at the
// first prompt's timestamp as well as the first matching provider event.
export function historyBeforeLive(
	past: ClaudeStreamEvent[],
	live: ClaudeStreamEvent[],
) {
	const ids = new Set<string>();
	let from = Number.POSITIVE_INFINITY;
	for (const event of live) {
		if ("uuid" in event && event.uuid) ids.add(event.uuid);
		if (event.type === "local_user_message" && event.at)
			from = Math.min(from, event.at);
	}
	const index = past.findIndex(
		(event) =>
			("uuid" in event && event.uuid && ids.has(event.uuid)) ||
			("timestamp" in event &&
				typeof event.timestamp === "string" &&
				Date.parse(event.timestamp) >= from),
	);
	return index < 0 ? past : past.slice(0, index);
}
