import type { ClaudeStreamEvent } from "./events";

/** Only the CLI's local command acknowledgement is authoritative. */
export function fastAcknowledgement(text: string): boolean | undefined {
	const match = /^(?:↯\s*)?fast mode\s+(?:is\s+)?(on|off)\b/i.exec(text.trim());
	return match ? match[1].toLowerCase() === "on" : undefined;
}

export function reportedClaudeSpeed(
	event: ClaudeStreamEvent,
): boolean | undefined {
	if (
		event.type !== "result" &&
		!(event.type === "system" && event.subtype === "init")
	)
		return;
	if (event.fast_mode_state === "off") return false;
	if (event.fast_mode_state === "on" || event.fast_mode_state === "cooldown")
		return true;
}

export function isFastCommandReply(event: ClaudeStreamEvent): boolean {
	if ("parent_tool_use_id" in event && event.parent_tool_use_id) return false;
	let text: string;
	if (event.type === "result" && event.num_turns === 0)
		text = event.result ?? "";
	else if (event.type === "assistant" && event.message.model === "<synthetic>")
		text = event.message.content
			.map((b) => (b.type === "text" ? b.text : ""))
			.join("");
	else return false;
	return /fast[ -]mode|\/fast\b/i.test(text);
}
