import { z } from "zod";
import type { CodexSessionState } from "./codex-session/types";
import {
	claudeMode,
	codexMode,
	type SessionRef,
	sessionRefSchema,
} from "./linked-devices";

const target = sessionRefSchema.pick({
	key: true,
	workspaceId: true,
	sessionId: true,
});
export const modeRequest = z.discriminatedUnion("provider", [
	target
		.extend({
			provider: z.literal("codex"),
			expected: codexMode,
			mode: codexMode,
		})
		.strict(),
	target
		.extend({
			provider: z.literal("claude"),
			expected: claudeMode,
			mode: claudeMode,
		})
		.strict(),
]);
export type ModeRequest = z.infer<typeof modeRequest>;

export function fullAccess(mode: ModeRequest["mode"]) {
	return mode === "full-access" || mode === "bypassPermissions";
}

export function codexModeOf(
	state: Pick<CodexSessionState, "plan" | "permission">,
) {
	return state.plan ? "plan" : (state.permission ?? "default");
}

export function resolveModeTarget(request: ModeRequest, ref?: SessionRef) {
	if (
		!ref ||
		request.key !== ref.key ||
		request.workspaceId !== ref.workspaceId ||
		request.provider !== ref.provider ||
		request.sessionId !== ref.sessionId ||
		request.expected !== (ref.provider === "codex" ? ref.codexMode : ref.mode)
	) {
		throw new Error(
			"The desktop conversation or its permissions changed. Reopen the menu and try again.",
		);
	}
	if (ref.status === "dormant" || !ref.status)
		throw new Error(
			"Resume this conversation before changing its permissions.",
		);
	if (ref.status === "working" || ref.status === "attention")
		throw new Error(
			"Finish the turn and answer pending requests before changing permissions.",
		);
	return ref;
}
