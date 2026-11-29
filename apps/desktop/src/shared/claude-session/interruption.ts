import type { ResultEvent, UserEvent } from "./events";

/** Claude writes a one-block user record for Stop, including in saved history. */
export function isInterruptMarker(event: UserEvent): boolean {
	if (event.parent_tool_use_id || ("isSidechain" in event && event.isSidechain))
		return false;
	const content = event.message.content;
	if (!Array.isArray(content) || content.length !== 1) return false;
	const block = content[0];
	return (
		block?.type === "text" &&
		(block.text === "[Request interrupted by user]" ||
			block.text === "[Request interrupted by user for tool use]")
	);
}

export function isInterruptedResult(event: ResultEvent): boolean {
	return (
		!event.parent_tool_use_id &&
		(event.terminal_reason === "aborted_streaming" ||
			event.terminal_reason === "aborted_tools")
	);
}
