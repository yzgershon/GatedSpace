import type { SessionRef } from "shared/linked-devices";

// Reserve both the pane and the native conversation. History, queued prompts
// and another window can address the same conversation through different keys.
const held = new Map<string, Set<symbol>>();
function keys(key: string, provider?: string, id?: string | null) {
	const result = [`pane:${key}`];
	if (id && (provider === "codex" || provider === "claude"))
		result.push(`${provider}:${id.toLowerCase()}`);
	return result;
}
export function reservePane(ref: SessionRef) {
	const token = Symbol();
	const entries = keys(ref.key, ref.provider, ref.sessionId);
	for (const entry of entries) {
		const group = held.get(entry) ?? new Set<symbol>();
		group.add(token);
		held.set(entry, group);
	}
	return () => {
		for (const entry of entries) {
			const group = held.get(entry);
			if (group?.delete(token) && !group.size) held.delete(entry);
		}
	};
}
export function assertCanWrite(
	key: string,
	provider?: string,
	id?: string | null,
) {
	if (keys(key, provider, id).some((entry) => held.has(entry)))
		throw new Error(
			"This session is continuing on another computer. Open the latest pane there.",
		);
}
