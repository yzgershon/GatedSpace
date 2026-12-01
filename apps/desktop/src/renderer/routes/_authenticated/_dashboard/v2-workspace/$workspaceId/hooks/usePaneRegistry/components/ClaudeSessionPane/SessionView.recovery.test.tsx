import { expect, spyOn, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import * as skin from "renderer/hooks/useSkinTokens";
import { resolveSkinTokens } from "renderer/hooks/useSkinTokens/skin-tokens";
import { useClaudeLayout } from "renderer/stores/claude-layout";
import type { ClaudeStreamEvent } from "shared/claude-session/events";
import {
	buildTimeline,
	emptyTimeline,
	type SessionTimeline,
	withUserMessage,
} from "shared/claude-session/timeline";
import * as accountChip from "./SessionAccountChip";
import * as composer from "./SessionComposer";
import { SessionView } from "./SessionView";

function renderPane(
	layout: "conversation" | "editor",
	timeline: SessionTimeline,
	restoring = false,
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
				restoring={restoring}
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
		expect(view).not.toContain("Claude is working");
		expect(view).not.toMatch(
			/Restart session|Set up Claude Code|Install Claude Code/,
		);
	}
});

test.each([
	"conversation",
	"editor",
] as const)("%s places live activity after the prompt inside the scrolling transcript", (layout) => {
	const live = withUserMessage(
		emptyTimeline(),
		"prompt",
		"Check the workspace",
		undefined,
		Date.now() - 2300,
	);
	const html = renderPane(layout, live);
	const transcript = html.match(
		/<section\b[^>]*aria-label="Claude transcript"[^>]*>([\s\S]*?)<\/section>/,
	)?.[1];
	expect(transcript).toMatch(
		/Check the workspace[\s\S]*aria-label="Claude is working"/,
	);
	expect(html.match(/aria-label="Claude is working"/g)).toHaveLength(1);
	expect(renderPane(layout, live, true)).not.toContain("Claude is working");
	expect(renderPane(layout, { ...live, status: "idle" })).not.toContain(
		"Claude is working",
	);
});

test.each([
	"conversation",
	"editor",
] as const)("%s remounts the timer from the turn start and omits an unknown duration", (layout) => {
	using clock = spyOn(Date, "now").mockReturnValue(20_000);
	const live = withUserMessage(
		emptyTimeline(),
		"a",
		"First request",
		undefined,
		4_000,
	);
	const other = withUserMessage(
		emptyTimeline(),
		"b",
		"Second request",
		undefined,
		18_000,
	);
	const elapsed = (state: SessionTimeline) =>
		renderPane(layout, state).match(
			/class="claude-working-time"[^>]*>([^<]+)</,
		)?.[1];
	expect(elapsed(live)).toBe("16s");
	expect(elapsed(other)).toBe("2s");
	clock.mockReturnValue(75_000);
	expect(elapsed(live)).toBe("1m 11s");
	expect(elapsed(other)).toBe("57s");
	expect(elapsed({ ...live, workingSince: undefined })).toBeUndefined();
});

test("Conversation folds activity between visible replies in live and restored turns", () => {
	const timeline = buildTimeline([
		{ type: "local_user_message", id: "prompt", text: "Check the layout" },
		{
			type: "assistant",
			uuid: "review",
			message: {
				content: [
					{
						type: "tool_use",
						id: "read",
						name: "Read",
						input: { file_path: "layout.ts" },
					},
					{ type: "text", text: "Checking the controls next." },
					{ type: "thinking", thinking: "Checking the layout." },
					{
						type: "tool_use",
						id: "shell",
						name: "Bash",
						input: { command: "wc -l layout.ts" },
					},
					{
						type: "tool_use",
						id: "search",
						name: "ToolSearch",
						input: { query: "browser" },
					},
					{ type: "text", text: "The controls fit." },
				],
			},
		},
	] as ClaudeStreamEvent[]);
	for (const status of ["streaming", "done"] as const) {
		const html = renderPane("conversation", { ...timeline, status });
		expect(html.match(/class="codex-group-heading"/g)).toHaveLength(2);
		expect(html).toMatch(
			/Read files[\s\S]*Checking the controls next\.[\s\S]*Reasoning summary, ran commands, used tools[\s\S]*The controls fit\./,
		);
		expect(html).not.toContain("wc -l layout.ts");
		expect(html).not.toContain("codex-action-trigger");
	}
});

test("the Editor retains both the active and finished thought duration across remounts", () => {
	using clock = spyOn(Date, "now").mockReturnValue(30_000);
	const events = [
		{
			type: "local_user_message",
			id: "prompt",
			text: "Review the change",
			at: 5_000,
		},
		{
			type: "stream_event",
			parent_tool_use_id: null,
			timestamp: new Date(18_000).toISOString(),
			event: {
				type: "content_block_start",
				index: 0,
				content_block: { type: "thinking", thinking: "Checking" },
			},
		},
	] as ClaudeStreamEvent[];
	const html = renderPane("editor", buildTimeline(events));
	expect(html).toMatch(/class="claude-working-time"[^>]*>12s</);
	expect(html).toMatch(/class="claude-working-time"[^>]*>25s</);
	events.push({
		type: "stream_event",
		parent_tool_use_id: null,
		timestamp: new Date(31_000).toISOString(),
		event: { type: "content_block_stop", index: 0 },
	} as ClaudeStreamEvent);
	clock.mockReturnValue(80_000);
	const after = renderPane("editor", buildTimeline(events));
	expect(after).toContain("Thought for 13s");
	expect(after).toMatch(/class="claude-working-time"[^>]*>1m 15s</);
});
