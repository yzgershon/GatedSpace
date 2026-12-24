import { toast } from "@superset/ui/sonner";
import { electronTrpcClient } from "renderer/lib/trpc-client";
import { publishSessionProgress } from "renderer/stores/session-progress";
import type { CodexSessionState } from "shared/codex-session/types";
import { linkedPane } from "shared/linked-devices";
import { codexProgress } from "shared/session-progress";
import { bindCodexDraftSession, updateCodexDraft } from "./draft";

const states = new Map<string, CodexSessionState>();
const listeners = new Map<string, Set<() => void>>();
export function getCodexSession(key: string) {
	return states.get(key);
}
export function publishCodexSession(state: CodexSessionState) {
	if (state.threadId) bindCodexDraftSession(state.key, state.threadId);
	// Update the desktop composer once per explicit remote change. Ordinary
	// stream frames must not overwrite a subsequent local choice or draft.
	if (
		!linkedPane(state.key) &&
		state.linkedModeChange &&
		state.linkedModeChange !== states.get(state.key)?.linkedModeChange
	) {
		updateCodexDraft(
			state.key,
			{ permission: state.permission, plan: state.plan },
			{ transient: true },
		);
	}
	states.set(state.key, state);
	publishSessionProgress(state.key, codexProgress(state));
	for (const listener of listeners.get(state.key) ?? []) listener();
}
export function subscribeCodexSession(key: string, listener: () => void) {
	let set = listeners.get(key);
	if (!set) {
		set = new Set();
		listeners.set(key, set);
	}
	set.add(listener);
	return () => {
		set.delete(listener);
		if (!set.size) listeners.delete(key);
	};
}
export async function disposeCodexSession(key: string) {
	try {
		if (!linkedPane(key))
			await electronTrpcClient.codexSession.close.mutate({ key });
	} catch (error) {
		toast.error("Could not disconnect Codex", {
			description: error instanceof Error ? error.message : String(error),
		});
	}
	states.delete(key);
	publishSessionProgress(key);
	for (const listener of listeners.get(key) ?? []) listener();
}
