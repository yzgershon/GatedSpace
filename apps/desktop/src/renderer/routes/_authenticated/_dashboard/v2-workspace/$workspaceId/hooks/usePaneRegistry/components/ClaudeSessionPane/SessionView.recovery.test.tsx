import { expect, spyOn, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import * as skin from "renderer/hooks/useSkinTokens";
import { resolveSkinTokens } from "renderer/hooks/useSkinTokens/skin-tokens";
import { useClaudeLayout } from "renderer/stores/claude-layout";
import type { ClaudeStreamEvent } from "shared/claude-session/events";
import {
	buildTimeline,
	type SessionTimeline,
} from "shared/claude-session/timeline";
import * as accountChip from "./SessionAccountChip";
import * as composer from "./SessionComposer";
import { SessionView } from "./SessionView";

function renderPane(
	layout: "conversation" | "editor",
	timeline: SessionTimeline,
) {
	// These controls read desktop stores that don't have a server snapshot.
	const chip = spyOn(accountChip, "SessionAccountChip").mockReturnValue(null);
	const input = spyOn(composer, "SessionComposer").mockReturnValue(
		<textarea />,
	);
	const prefs = spyOn(skin, "useSkinTokens").mockReturnValue(
		resolveSkinTokens("liquid-glass"),
	);
	const serverState = useClaudeLayout.getInitialState();
	const saved = serverState.layout;
	serverState.layout = layout;
	try {
		const noop = () => {};
		return renderToStaticMarkup(
			<SessionView
				timeline={timeline}
				draftKey="actual-pane"
				hasSavedSession
				mode="manual"
				effort="xhigh"
				onRestart={noop}
				onContinue={async () => {}}
				onSend={noop}
				onInterrupt={noop}
				onModeChange={noop}
				onEffortChange={noop}
			/>,
		);
	} finally {
		serverState.layout = saved;
		prefs.mockRestore();
		input.mockRestore();
		chip.mockRestore();
	}
}

test.each([
	"conversation",
	"editor",
] as const)("%s renders the right recovery controls for a stopped turn and a quota block", (layout) => {
	const stopped = buildTimeline([
		{
			type: "user",
			uuid: "stop",
			timestamp: "2026-11-29T04:05:12.655Z",
			message: {
				role: "user",
				content: [{ type: "text", text: "[Request interrupted by user]" }],
			},
		},
		{
			type: "result",
			uuid: "receipt",
			is_error: true,
			result: "",
			total_cost_usd: 28.962,
			terminal_reason: "aborted_streaming",
			duration_ms: 11428,
			num_turns: 3,
		},
	] as ClaudeStreamEvent[]);
	const blocked = buildTimeline([
		{
			type: "local_usage_recovery",
			recovery: {
				id: "quota",
				message: "Usage limit reached",
				autoContinue: false,
				continuing: false,
				resetAt: 1234567,
			},
		},
	]);
	const stopView = renderPane(layout, stopped);
	const quotaView = renderPane(layout, blocked);
	expect(stopView.includes('class="claude-conversation"')).toBe(
		layout === "conversation",
	);
	expect(stopView.match(/Response stopped/g)).toHaveLength(1);
	expect(stopView).toContain("2026-11-29T04:05:12.655Z");
	expect(stopView).not.toMatch(
		/Failed|Request interrupted by user|Auto-continue/,
	);
	expect(quotaView).toContain("Usage limit reached");
	expect(quotaView).toContain("Auto-continue at reset");
	for (const view of [stopView, quotaView]) {
		expect(view).toContain("Continue session");
		expect(view).not.toMatch(
			/Restart session|Set up Claude Code|Install Claude Code/,
		);
	}
});
