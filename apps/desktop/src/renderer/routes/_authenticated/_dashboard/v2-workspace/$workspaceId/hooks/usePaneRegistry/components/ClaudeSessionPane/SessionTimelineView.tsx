/** Both Claude layouts render the same live or restored transcript. */
import { cn } from "@superset/ui/utils";
import { ChevronRight } from "lucide-react";
import {
	memo,
	type RefObject,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { createPortal } from "react-dom";
import {
	ConversationMessage,
	MessageTime,
} from "renderer/components/SessionConversation/ConversationMessage";
import { ConversationNavigation } from "./ConversationNavigation";
import "renderer/components/CodexSession/codex-session.css";
import "renderer/components/CodexSession/components/CodexTranscript/activity.css";
import { MarkdownRenderer } from "renderer/components/MarkdownRenderer";
import { useSkinTokens } from "renderer/hooks/useSkinTokens";
import { useClaudeLayout } from "renderer/stores/claude-layout";
import { useResolvedTheme } from "renderer/stores/theme";
import {
	groupSubagents,
	type SessionTimeline,
	type ThinkingItem,
	type TimelineItem,
	type ToolItem,
	type UserTextItem,
} from "shared/claude-session/timeline";
import { getEditorTheme } from "shared/themes";
import { ClaudeActivityRow } from "./ClaudeActivityRow";
import { ImageChip } from "./ImageChip";
import { DIFF_MAX_CHARS, SessionDiff } from "./SessionDiff";
import {
	conversationItems,
	foldRuns,
	foldSummary,
	itemsWithRecoveryCard,
} from "./tool-folding";
import { useTranscriptWindow } from "./useTranscriptWindow";
import { WorkingIndicator } from "./WorkingIndicator";
import { formatThought } from "./working-indicator";

/**
 * Every tool body collapses to the same ten lines.
 *
 * Uniform on purpose: when each kind of body picked its own height, a run of
 * calls became a ragged column and the eye had to re-find the left edge on every
 * one. Ten is about what you can read without deciding to read it.
 *
 * Heights are derived from the line-height each body actually renders at, so
 * "ten lines" stays ten lines rather than drifting when a font size changes.
 */
const MAX_BODY_LINES = 10;
/** 11.5px mono at leading-relaxed. */
const MONO_LINE_HEIGHT = 19;
/** Set on the diff viewer as --diffs-line-height. */
const DIFF_LINE_HEIGHT = 17;

const OUTPUT_MAX_HEIGHT = MAX_BODY_LINES * MONO_LINE_HEIGHT;
const DIFF_MAX_HEIGHT = MAX_BODY_LINES * DIFF_LINE_HEIGHT;

/**
 * The pinned prompt gets far less, because it's pinned. A ten-line question
 * stuck to the top of the screen is a ten-line hole in the answer you're
 * reading, which is the opposite of what pinning it was for.
 */
const PROMPT_MAX_LINES = 3;
const PROMPT_LINE_HEIGHT = 20;
/**
 * The fade has to be shorter than the clamp, or it washes out text that is
 * still meant to be readable. At two lines a 32px fade covered most of the
 * second one, which made the pinned prompt look broken rather than truncated.
 * Three lines affords a little more, and the extra height is what makes it
 * read as "there is more" rather than as a rendering artefact.
 */
const PROMPT_FADE_HEIGHT = 22;

/** Shells get the IN/OUT treatment: their input is as interesting as their output. */
const SHELL_TOOLS = new Set(["Bash", "PowerShell", "BashOutput", "KillShell"]);
/** These change a file, so the change itself is the right summary. */
const EDIT_TOOLS = new Set(["Edit", "MultiEdit", "Write", "NotebookEdit"]);
/** Their header already says everything; a body would only be noise. */
const HEADER_ONLY_TOOLS = new Set(["Read", "TodoWrite"]);
/** Searches: how many hits is the answer, the hits themselves rarely are. */
const SEARCH_TOOLS = new Set(["Glob", "Grep"]);

type DotState = "prose" | "running" | "success" | "error";

/**
 * Smoothly animate an auto-height region open/closed via the grid-rows
 * 0fr↔1fr trick (transitions height that `height:auto` can't).
 */
function Collapse({
	open,
	children,
}: {
	open: boolean;
	children: React.ReactNode;
}) {
	return (
		<div
			className={cn(
				"grid transition-[grid-template-rows] duration-200 ease-out",
				open ? "grid-rows-[1fr]" : "grid-rows-[0fr]",
			)}
		>
			<div className="overflow-hidden">{children}</div>
		</div>
	);
}

/**
 * Clock time against a message, top-right of its row.
 *
 * Absolutely positioned and `select-none`, for the reason the prompt's own
 * stamp is: it must not reflow the text it labels, and it must not end up in
 * a copied selection of the reply.
 *
 * Renders nothing without a time. The CLI only stamps some events, and every
 * transcript written before the field existed has none — absent has to mean
 * "no time to show" rather than a default that would be wrong.
 */
function MessageClock({ at }: { at?: number }) {
	const { messageTimestamps } = useSkinTokens();
	if (!messageTimestamps || at === undefined) return null;
	return (
		<span className="pointer-events-none absolute top-0.5 right-0 select-none font-mono text-[9.5px] text-muted-foreground/40 tabular-nums">
			{new Date(at).toLocaleTimeString(undefined, {
				hour: "numeric",
				minute: "2-digit",
			})}
		</span>
	);
}

/**
 * One step in a turn: a status dot in the left gutter, content to its right.
 * The dot is deliberately unconnected — see the file header.
 */
function Row({
	state,
	children,
}: {
	state: DotState;
	children: React.ReactNode;
}) {
	return (
		<div data-claude-row={state} className="relative pl-8">
			<span
				className={cn(
					"absolute top-[7px] left-2 size-[7px] shrink-0 rounded-full",
					state === "success" && "bg-success",
					state === "error" && "bg-destructive",
					state === "running" && "animate-pulse bg-warning",
					state === "prose" && "bg-muted-foreground/40",
				)}
			/>
			<div className="min-w-0">{children}</div>
		</div>
	);
}

function ThinkingBlock({
	item,
	streaming,
}: {
	item: ThinkingItem;
	streaming: boolean;
}) {
	const [open, setOpen] = useState(false);
	const startedAt = useRef(Date.now());
	const [tookMs, setTookMs] = useState<number | null>(null);

	// Freeze the duration the moment it stops streaming. The fold can't carry
	// this — it's a pure function of the event list and has no clock — so the
	// renderer times what it watched, then keeps the number.
	useEffect(() => {
		if (streaming || tookMs !== null) return;
		setTookMs(Date.now() - startedAt.current);
	}, [streaming, tookMs]);

	return (
		<Row state="prose">
			<button
				type="button"
				onClick={() => setOpen((v) => !v)}
				className="-ml-4 flex items-center gap-1 text-[13px] text-muted-foreground/80 transition-colors hover:text-foreground focus-visible:outline-none"
			>
				<ChevronRight
					className={cn(
						"size-3 transition-transform duration-200",
						open && "rotate-90",
					)}
				/>
				{streaming ? (
					<WorkingIndicator startedAt={startedAt.current} phrase={false} />
				) : (
					// Past tense with a duration, so a long pause is explained after the
					// fact instead of just having felt long.
					<span>
						Thought{tookMs === null ? "" : ` for ${formatThought(tookMs)}`}
					</span>
				)}
			</button>
			<Collapse open={open}>
				<div className="whitespace-pre-wrap pt-1 text-xs text-muted-foreground/80 italic">
					{item.text}
				</div>
			</Collapse>
		</Row>
	);
}

/** A string field off a tool's input, or undefined when it's absent or blank. */
function str(input: Record<string, unknown>, key: string): string | undefined {
	const value = input[key];
	return typeof value === "string" && value.trim() ? value : undefined;
}

interface ToolArgument {
	/** Shown dim ahead of the value, e.g. `pattern:` — the CLI's own param name. */
	label?: string;
	value: string;
	/** Paths, patterns and commands are monospaced; prose descriptions aren't. */
	mono: boolean;
}

/**
 * The one argument that says what a call was about.
 *
 * Which field that is depends on the tool, so this dispatches rather than
 * scanning a priority list: a search's pattern wants its param name shown (the
 * extension prints `pattern: "…"`), a shell's `description` is prose and reads
 * wrong in monospace, and Task has neither a path nor a command — without its
 * description the row says only "Task", which is the least useful thing on
 * screen at the moment it matters most.
 */
export function toolArgument(item: ToolItem): ToolArgument | null {
	const input = item.input;

	if (SEARCH_TOOLS.has(item.name)) {
		const pattern = str(input, "pattern");
		if (pattern)
			return { label: "pattern:", value: `"${pattern}"`, mono: true };
	}

	if (SHELL_TOOLS.has(item.name) || item.name === "Task") {
		const description = str(input, "description");
		if (description) return { value: description, mono: false };
	}

	const path = str(input, "file_path") ?? str(input, "path");
	if (path) return { value: path, mono: true };

	const mono =
		str(input, "command") ?? str(input, "url") ?? str(input, "pattern");
	if (mono) return { value: mono, mono: true };

	const prose = str(input, "description") ?? str(input, "query");
	if (prose) return { value: prose, mono: false };

	return null;
}

function countLines(text: string): number {
	if (!text) return 0;
	return text.split("\n").length;
}

/** The old/new pairs an edit tool is about to apply, in order. */
export function editPairs(
	item: ToolItem,
): { oldString: string; newString: string }[] {
	const input = item.input;

	// MultiEdit carries a list; each entry has the same shape as a single Edit.
	const edits = input.edits;
	if (Array.isArray(edits)) {
		return edits.flatMap((edit) => {
			if (!edit || typeof edit !== "object") return [];
			const record = edit as Record<string, unknown>;
			const oldString =
				typeof record.old_string === "string" ? record.old_string : "";
			const newString =
				typeof record.new_string === "string" ? record.new_string : "";
			if (!oldString && !newString) return [];
			return [{ oldString, newString }];
		});
	}

	const oldString =
		typeof input.old_string === "string" ? input.old_string : "";
	const newString =
		typeof input.new_string === "string" ? input.new_string : "";
	if (oldString || newString) return [{ oldString, newString }];

	// Write (and NotebookEdit) replace the file outright: everything is new.
	const content =
		typeof input.content === "string"
			? input.content
			: typeof input.new_source === "string"
				? input.new_source
				: "";
	if (content) return [{ oldString: "", newString: content }];

	return [];
}

/**
 * "Added 8 lines" / "Removed 3 lines" / "Edited" — the net line delta, which is
 * what the extension shows and the only number worth a whole line here.
 */
export function editSummary(item: ToolItem): string | null {
	const pairs = editPairs(item);
	if (pairs.length === 0) return null;
	let delta = 0;
	for (const pair of pairs) {
		delta += countLines(pair.newString) - countLines(pair.oldString);
	}
	if (delta > 0) return `Added ${delta} line${delta === 1 ? "" : "s"}`;
	if (delta < 0) {
		const removed = -delta;
		return `Removed ${removed} line${removed === 1 ? "" : "s"}`;
	}
	return "Edited";
}

/**
 * "Found 3 files" for a search. Derived from the output rather than reported by
 * the tool, so it stays honest when a search returns nothing.
 */
export function searchSummary(item: ToolItem): string | null {
	if (item.status === "running") return null;
	const output = item.output?.trim();
	if (!output) return "No matches";
	const hits = output.split("\n").filter((line) => line.trim()).length;
	if (item.name === "Glob") return `Found ${hits} file${hits === 1 ? "" : "s"}`;
	return `Found ${hits} match${hits === 1 ? "" : "es"}`;
}

/** A dim line under a tool header: the summary that stands in for a body. */
function ToolNote({ children }: { children: React.ReactNode }) {
	return (
		<div className="pt-0.5 text-[12.5px] text-muted-foreground/75">
			{children}
		</div>
	);
}

/**
 * Text clamped to a few lines until asked otherwise. Overflow is measured rather
 * than counted, because one very long wrapped line overflows just as easily as
 * forty short ones.
 */
function Clamped({
	children,
	maxHeight,
	lines,
	fade,
	fadeColor,
}: {
	children: React.ReactNode;
	maxHeight: number;
	/** Shown on the toggle so expanding isn't a blind click. */
	lines?: number;
	/**
	 * Gradient `from-` class matching the surface behind the clipped content.
	 * Works where the surface is one of ours; see `fadeColor` for the rest.
	 */
	fade?: string;
	/**
	 * A resolved CSS colour, for surfaces the THEME paints rather than Tailwind —
	 * a diff sets its own `backgroundColor` from the editor theme, so no `from-`
	 * class can match it and fading to one reads as a rendering bug. Passing the
	 * real colour is what lets an edit fade like everything else instead of
	 * ending in a hard cut.
	 */
	fadeColor?: string;
}) {
	const [expanded, setExpanded] = useState(false);
	const [overflowing, setOverflowing] = useState(false);
	const boxRef = useRef<HTMLDivElement>(null);

	// No dependency list: content grows as a tool streams, and the measurement is
	// cheap and idempotent. Once expanded we stop measuring, so the toggle keeps
	// showing "Show less" instead of vanishing at full height.
	useEffect(() => {
		const el = boxRef.current;
		if (!el || expanded) return;
		setOverflowing(el.scrollHeight > el.clientHeight + 1);
	});

	return (
		/*
		 * The toggle floats INSIDE the panel and only on hover.
		 *
		 * It used to be a full-width bordered row beneath the body, which cost a
		 * whole line of vertical space on every clipped tool call — in a pane
		 * where vertical space is the entire currency — to say something the fade
		 * already says. Overlaying it costs nothing and matches the reference.
		 */
		<div className="group/clamp relative">
			<div className="relative">
				<div
					ref={boxRef}
					className={cn(!expanded && "overflow-hidden")}
					style={expanded ? undefined : { maxHeight }}
				>
					{children}
				</div>
				{!expanded && overflowing && (fade || fadeColor) ? (
					<div
						className={cn(
							"pointer-events-none absolute inset-x-0 bottom-0 h-10",
							fade && "bg-gradient-to-t to-transparent",
							fade,
						)}
						style={
							fadeColor
								? {
										background: `linear-gradient(to top, ${fadeColor}, transparent)`,
									}
								: undefined
						}
					/>
				) : null}
			</div>
			{overflowing ? (
				<button
					type="button"
					onClick={() => setExpanded((v) => !v)}
					// The line count moves to the tooltip. It was worth a column in a
					// full-width row; it is not worth widening a floating chip.
					title={lines ? `${lines} line${lines === 1 ? "" : "s"}` : undefined}
					className={cn(
						"absolute right-2 bottom-2 rounded-md border border-border bg-popover px-2 py-0.5 text-[11px] text-muted-foreground shadow-sm transition-opacity hover:text-foreground",
						// Keyboard users never hover, so focus has to reveal it too or
						// the control is unreachable without a mouse.
						"opacity-0 group-hover/clamp:opacity-100 focus-visible:opacity-100 focus-visible:outline-none",
					)}
				>
					{expanded ? "Show less" : "Click to expand"}
				</button>
			) : null}
		</div>
	);
}

/** A bordered panel below a tool header — the frame every tool body shares. */
function ToolPanel({ children }: { children: React.ReactNode }) {
	return (
		// No fill, only a border — sampled off the reference, where an IN/OUT panel
		// sits directly on the page. A tinted panel turned every shell call into a
		// heavy block and made a run of them read as stripes.
		//
		// mt-1: the body belongs to the header above it, so the gap that binds
		// them has to stay smaller than the gap BETWEEN calls, or a run of tools
		// reads as evenly-spaced fragments instead of header-plus-body pairs.
		<div className="mt-1 overflow-hidden rounded-lg border border-border/70">
			{children}
		</div>
	);
}

/**
 * One labelled stream inside a shell panel. The label sits in its own narrow
 * column so the command and its output line up under each other, which is what
 * makes a long command scannable next to the output it produced.
 *
 * Content doesn't wrap — it scrolls. A wrapped shell command loses the shape
 * that makes it readable.
 */
function StreamRow({
	label,
	text,
	clamp,
}: {
	label: string;
	text: string;
	clamp?: number;
}) {
	const body = (
		<pre className="min-w-0 flex-1 overflow-x-auto whitespace-pre px-3 py-[5px] font-mono text-[11.5px] leading-relaxed text-muted-foreground [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
			{text}
		</pre>
	);
	return (
		<div className="flex">
			<span className="w-9 shrink-0 select-none py-[5px] pl-3 font-mono text-[10px] uppercase tracking-wider text-muted-foreground/45">
				{label}
			</span>
			{clamp ? (
				<div className="min-w-0 flex-1">
					<Clamped
						maxHeight={clamp}
						lines={countLines(text)}
						fade="from-background"
					>
						{body}
					</Clamped>
				</div>
			) : (
				body
			)}
		</div>
	);
}

function ShellPanel({ item }: { item: ToolItem }) {
	const command = str(item.input, "command");
	const output = item.output?.replace(/\s+$/, "");
	if (!command && !output) return null;
	return (
		<ToolPanel>
			{command ? (
				<StreamRow label="in" text={command} clamp={OUTPUT_MAX_HEIGHT} />
			) : null}
			{command && output ? (
				<div className="mx-3 border-border/50 border-t" />
			) : null}
			{output ? (
				<StreamRow label="out" text={output} clamp={OUTPUT_MAX_HEIGHT} />
			) : null}
		</ToolPanel>
	);
}

function DiffPanel({ item }: { item: ToolItem }) {
	// The same colour SessionDiff paints itself with, so the clip fades into the
	// diff instead of ending on a hard edge.
	const theme = useResolvedTheme();
	const diffSurface = getEditorTheme(theme).colors.background;
	const path =
		str(item.input, "file_path") ?? str(item.input, "path") ?? "file";
	const pairs = editPairs(item);
	const tooBig = pairs.some(
		(pair) => pair.oldString.length + pair.newString.length > DIFF_MAX_CHARS,
	);
	if (pairs.length === 0 || tooBig) return null;
	return (
		<ToolPanel>
			<Clamped maxHeight={DIFF_MAX_HEIGHT} fadeColor={diffSurface}>
				<div className="flex flex-col">
					{pairs.map((pair, index) => (
						<SessionDiff
							// Edits within one call have no id of their own; position is
							// stable because the input never changes once the call exists.
							key={`${item.toolUseId}-${index}`}
							filePath={path}
							oldString={pair.oldString}
							newString={pair.newString}
						/>
					))}
				</div>
			</Clamped>
		</ToolPanel>
	);
}

function OutputPanel({ text }: { text: string }) {
	return (
		<ToolPanel>
			<Clamped
				maxHeight={OUTPUT_MAX_HEIGHT}
				lines={countLines(text)}
				fade="from-background"
			>
				<pre className="overflow-x-auto whitespace-pre-wrap break-words px-3 py-[5px] font-mono text-[11.5px] leading-relaxed text-muted-foreground">
					{text}
				</pre>
			</Clamped>
		</ToolPanel>
	);
}

/**
 * A tool call: header line, then whatever body that tool earns.
 *
 * Errors always show their output regardless of the tool's usual treatment — a
 * failed Read that says nothing is the worst row on the screen.
 */
/**
 * A folded run of bodyless tool calls, as one line.
 *
 * Expandable, which the reference's version is not. Folding is about the
 * transcript staying readable while an agent reads twenty files; it is not
 * about hiding what it read, and the moment you want to know, you want the
 * list rather than a rerun.
 *
 * The trailing count is `N steps`, NOT the reference's `[hooks: N]`. There is
 * no hook here to count — that is a concept from the other app — and borrowing
 * the label for a number that means something else is how a UI starts lying.
 */
function FoldedTools({ items }: { items: ToolItem[] }) {
	const [open, setOpen] = useState(false);
	return (
		<div className="flex flex-col">
			<button
				type="button"
				onClick={() => setOpen((v) => !v)}
				className="flex w-full items-baseline gap-2 pl-8 text-left focus-visible:outline-none"
				aria-expanded={open}
			>
				<span
					aria-hidden
					className="-ml-[26px] w-[18px] shrink-0 text-[10px] text-muted-foreground/45"
				>
					◆
				</span>
				<span className="min-w-0 flex-1 truncate text-[12.5px] text-muted-foreground/70">
					{foldSummary(items)}
				</span>
				<span className="shrink-0 font-mono text-[10px] text-muted-foreground/35 tabular-nums">
					{items.length} steps
				</span>
			</button>
			<Collapse open={open}>
				<div className="mt-2 flex flex-col gap-2">
					{items.map((item) => (
						<ToolCall key={item.id} item={item} />
					))}
				</div>
			</Collapse>
		</div>
	);
}

function ToolCall({
	item,
	children,
}: {
	item: ToolItem;
	children?: React.ReactNode;
}) {
	const argument = toolArgument(item);
	const output = item.output?.replace(/\s+$/, "") ?? "";
	const failed = item.status === "error";

	let body: React.ReactNode = null;
	if (item.status === "interrupted") {
		body = <ToolNote>Interrupted before a result was received.</ToolNote>;
	} else if (failed && output) {
		body = <OutputPanel text={output} />;
	} else if (SHELL_TOOLS.has(item.name)) {
		body = <ShellPanel item={item} />;
	} else if (EDIT_TOOLS.has(item.name)) {
		const summary = editSummary(item);
		body = (
			<>
				{summary ? <ToolNote>{summary}</ToolNote> : null}
				<DiffPanel item={item} />
			</>
		);
	} else if (SEARCH_TOOLS.has(item.name)) {
		const summary = searchSummary(item);
		body = summary ? <ToolNote>{summary}</ToolNote> : null;
	} else if (HEADER_ONLY_TOOLS.has(item.name)) {
		body = null;
	} else if (output) {
		body = <OutputPanel text={output} />;
	}

	return (
		<Row state={item.status === "interrupted" ? "prose" : item.status}>
			{/*
			 * No per-tool spinner. `Row` already pulses its dot while a tool runs
			 * and turns it green when it finishes, and the working line above is
			 * animating for the whole turn — a third moving thing on the same row
			 * just made the pane look busy rather than informative. The dot carries
			 * the state; the name and its output carry the content.
			 */}
			<div className="flex min-w-0 items-baseline gap-2">
				<span className="shrink-0 font-semibold text-[13.5px] text-foreground">
					{item.name}
				</span>
				{argument ? (
					<span className="min-w-0 truncate">
						{argument.label ? (
							<span className="font-mono text-[12px] text-muted-foreground/60">
								{argument.label}{" "}
							</span>
						) : null}
						<span
							className={cn(
								"text-muted-foreground",
								argument.mono ? "font-mono text-[12px]" : "text-[13px]",
							)}
						>
							{argument.value}
						</span>
					</span>
				) : null}
			</div>
			{body}
			{children}
		</Row>
	);
}

/** Blinking block cursor trailing live text, so you can see it being written. */
function StreamingCaret() {
	return (
		<span className="ml-0.5 inline-block h-3.5 w-1.5 translate-y-[1px] animate-pulse rounded-[1px] bg-foreground/70 align-baseline" />
	);
}

function SubagentGroup({
	items,
	drafts,
	label,
}: {
	items: TimelineItem[];
	drafts: ReadonlySet<string> | undefined;
	/** The subagent type that ran, when the Task call named one. */
	label?: string;
}) {
	const [open, setOpen] = useState(false);
	const steps = items.length;
	return (
		<div className="mt-1.5 overflow-hidden rounded-lg border border-border/60 bg-card/30">
			<button
				type="button"
				onClick={() => setOpen((v) => !v)}
				className="flex w-full items-center gap-1.5 px-2.5 py-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none"
			>
				<ChevronRight
					className={cn(
						"size-3 transition-transform duration-200",
						open && "rotate-90",
					)}
				/>
				{label ?? "Subagent"} · {steps} step{steps === 1 ? "" : "s"}
			</button>
			{open && (
				<Collapse open={open}>
					<div className="flex flex-col gap-2 border-border/60 border-t py-2">
						{items.map((child) => (
							<TimelineItemRow
								key={child.id}
								item={child}
								subagentChildren={undefined}
								subagentDrafts={undefined}
								streaming={drafts?.has(child.id) ?? false}
							/>
						))}
					</div>
				</Collapse>
			)}
		</div>
	);
}

/**
 * One row of the transcript. MEMOIZED, and the prop shape exists to make that
 * memo actually hit.
 *
 * Every token of a streaming reply produces a new timeline, and this list is
 * not virtualised — so before this, one delta re-rendered every row of the
 * whole conversation, several times a second, and the cost grew with the length
 * of the conversation. That is most of what "not snappy while an agent is
 * working" was.
 *
 * `applyEvent` rebuilds the items array but keeps the OBJECT IDENTITY of every
 * item it did not touch (`items.map(i => i.id === id ? {...} : i)`), so `item`
 * is a stable reference for every row except the one being written. The other
 * two props used to defeat that: `groups` was a Map rebuilt on every render and
 * `drafts` a Set that changes on every delta, so both were a new reference each
 * time and the memo would never have hit. Passing the already-resolved children
 * and a plain boolean makes the props of an untouched row identical between
 * renders, which is the whole point.
 */
const TimelineItemRow = memo(function TimelineItemRow({
	item,
	subagentChildren,
	subagentDrafts,
	streaming,
}: {
	item: TimelineItem;
	/** Children of this tool call, when it spawned a subagent. */
	subagentChildren: TimelineItem[] | undefined;
	/**
	 * The live draft set, passed ONLY to rows that have subagent children —
	 * those render nested rows that need it. Left undefined everywhere else so
	 * the prop stays referentially stable and the memo above still hits, which
	 * is every row that is not a subagent tool call.
	 */
	subagentDrafts: ReadonlySet<string> | undefined;
	/** Whether THIS row is the one currently being written. */
	streaming: boolean;
}) {
	const { messageTimestamps } = useSkinTokens();
	switch (item.kind) {
		case "user":
			// Prompts are rendered by the turn wrapper, which frames the turn.
			return null;
		case "text":
			return (
				<Row state="prose">
					{/*
					 * `relative` + a reserved right pad so the clock can be absolutely
					 * placed. In flow it would sit after a markdown block and land
					 * under the last paragraph rather than beside the first line.
					 */}
					<div
						className={cn(
							"relative text-[13.5px] text-foreground",
							// Reserved whether or not this message has a stamp, so prose
							// does not reflow as timestamps appear down the transcript.
							messageTimestamps && "pr-12",
						)}
					>
						<MessageClock at={item.at} />
						{/*
						 * MarkdownRenderer is built for full-page documents: its article
						 * carries px-8 py-6 and the wrapper is a full-height scroller.
						 * Inline in a timeline row that reads as prose indented away from
						 * the tool names, floating in vertical space, inside a nested
						 * scroll container. Undo all three here rather than changing a
						 * component the document views depend on.
						 */}
						<MarkdownRenderer
							content={item.text}
							// A session carries plenty of text that isn't authored markdown
							// — /usage output, listings, anything a slash command prints.
							// Those arrive with real newlines, and the standard markdown
							// rule turns them into one run-on paragraph.
							breaks
							// overflow-y-visible, not overflow-visible: tailwind-merge treats
							// those as different groups, so only the matching one overrides
							// the component's own overflow-y-auto.
							className="h-auto overflow-y-visible [&_article]:max-w-none [&_article]:p-0 [&_article>*:first-child]:mt-0 [&_article>*:last-child]:mb-0"
						/>
						{streaming ? <StreamingCaret /> : null}
					</div>
				</Row>
			);
		case "thinking":
			return <ThinkingBlock item={item} streaming={streaming} />;
		case "tool": {
			return (
				<ToolCall item={item}>
					{subagentChildren ? (
						<SubagentGroup items={subagentChildren} drafts={subagentDrafts} />
					) : null}
				</ToolCall>
			);
		}
		case "notice":
			if (item.interrupted) {
				return (
					<div className="flex items-center gap-2 text-xs text-muted-foreground">
						<span>{item.text}</span>
						{item.at !== undefined && <MessageTime at={item.at} />}
					</div>
				);
			}
			// A boundary, not a problem: the conversation carries on, it just runs
			// differently from here. A wavy rule reads as a seam in the transcript
			// where a bordered callout would read as something having gone wrong.
			if (item.divider) {
				return (
					<div className="flex items-center gap-3 py-1 text-muted-foreground/50">
						<span className="timeline-squiggle h-2 flex-1" aria-hidden="true" />
						<span className="shrink-0 text-[11px]">{item.text}</span>
						<span className="timeline-squiggle h-2 flex-1" aria-hidden="true" />
					</div>
				);
			}
			return (
				<Row state={item.fatal ? "error" : "prose"}>
					<div
						className={cn(
							"whitespace-pre-wrap break-words rounded-md border px-2.5 py-1.5 text-xs",
							item.fatal
								? "border-destructive/40 bg-destructive/5 text-foreground"
								: "border-warning/40 bg-warning/5 text-muted-foreground",
						)}
					>
						{item.text}
					</div>
				</Row>
			);
		case "result":
			return (
				<Row state={item.isError ? "error" : "success"}>
					<div className="text-xs text-muted-foreground/70">
						{item.isError ? "Failed" : "Done"} · {item.numTurns} turn
						{item.numTurns === 1 ? "" : "s"} · ${item.costUsd.toFixed(4)} ·{" "}
						{(item.durationMs / 1000).toFixed(1)}s
					</div>
				</Row>
			);
		default:
			return null;
	}
});

/**
 * The turn's prompt, pinned and clamped.
 *
 * Click to open it; click again to put it back. Measured rather than counted,
 * because one long wrapped line fills three rows just as well as three short
 * ones, and a "show more" that appears on a two-word prompt looks broken.
 */
function PinnedPrompt({ prompt }: { prompt: UserTextItem }) {
	const { promptAccentBar, messageTimestamps } = useSkinTokens();
	const [expanded, setExpanded] = useState(false);
	const [overflowing, setOverflowing] = useState(false);
	const textRef = useRef<HTMLDivElement>(null);

	// No dependency list: cheap, idempotent, and the text can arrive late on a
	// replayed transcript. Measuring stops once expanded so the control doesn't
	// vanish at full height.
	useEffect(() => {
		const el = textRef.current;
		if (!el || expanded) return;
		setOverflowing(el.scrollHeight > el.clientHeight + 1);
	});

	const clamped = !expanded && overflowing;

	return (
		/*
		 * The hairline border and the deeper shadow are what stop this reading as
		 * part of the conversation. It is pinned, so content scrolls UNDER it —
		 * without an edge of its own the two merge and the pane looks like it is
		 * rendering wrong.
		 */
		<div
			className={cn(
				"sticky top-0 z-10 rounded-lg border border-border/50 bg-card px-4 py-2.5 text-[13.5px] text-foreground shadow-[0_1px_0_theme(colors.white/6%)_inset,0_6px_16px_-8px_rgb(0_0_0/0.55)]",
				messageTimestamps && prompt.at !== undefined && "pr-16",
				/*
				 * The accent rule is `before:` rather than a real element so it can
				 * be inset from the rounded corners without a wrapper. It stops at
				 * top-2.5/bottom-2.5 on purpose — running the full height would
				 * poke past the radius and read as a rendering fault.
				 */
				promptAccentBar &&
					"before:absolute before:top-2.5 before:bottom-2.5 before:left-0 before:w-[2px] before:rounded-full before:bg-highlight before:content-['']",
			)}
		>
			{/*
			 * Absolute so it never reflows the prompt text, and only rendered when
			 * the event actually carried a time — a transcript folded from disk
			 * predates the field, and an invented time is worse than none.
			 */}
			{messageTimestamps && prompt.at !== undefined ? (
				<span className="absolute top-2.5 right-3 select-none font-mono text-[9.5px] text-muted-foreground/40 tabular-nums">
					{new Date(prompt.at).toLocaleTimeString(undefined, {
						hour: "numeric",
						minute: "2-digit",
					})}
				</span>
			) : null}
			{prompt.attachments?.length ? (
				<div className="mb-1.5 flex flex-wrap items-start gap-1.5">
					{prompt.attachments.map((attachment, index) => (
						<ImageChip
							key={`${attachment.name}-${index}`}
							attachment={attachment}
						/>
					))}
				</div>
			) : null}
			{prompt.text ? (
				<button
					type="button"
					onClick={() => overflowing && setExpanded((v) => !v)}
					className={cn(
						"block w-full text-left focus-visible:outline-none",
						overflowing ? "cursor-pointer" : "cursor-default",
					)}
					aria-expanded={overflowing ? expanded : undefined}
				>
					<div className="relative">
						{/*
						 * The clamp is keyed off `expanded` ALONE, never off the overflow
						 * measurement.
						 *
						 * Keying it off `clamped` (which required `overflowing`) was a
						 * deadlock, and the reason this control has never once appeared:
						 * with no maxHeight the div renders at its natural height, so
						 * scrollHeight equals clientHeight, so `overflowing` stays false,
						 * so the maxHeight that would have made it overflow is never
						 * applied. The measurement can only see overflow that the clamp
						 * itself creates.
						 */}
						<div
							ref={textRef}
							className={cn(
								"whitespace-pre-wrap break-words",
								!expanded && "overflow-hidden",
							)}
							style={
								!expanded
									? { maxHeight: PROMPT_MAX_LINES * PROMPT_LINE_HEIGHT }
									: undefined
							}
						>
							{prompt.text}
						</div>
						{clamped ? (
							<div
								className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-card to-transparent"
								style={{ height: PROMPT_FADE_HEIGHT }}
							/>
						) : null}
					</div>
					{overflowing ? (
						/*
						 * A chevron rather than a text link. Clicking to expand already
						 * worked; nothing said so, because "Show more" under a clamped
						 * block reads as a label rather than an affordance. The arrow
						 * points the way it will move and turns as it opens.
						 */
						<span className="mt-1 flex items-center gap-1 text-[11px] text-muted-foreground/70">
							<ChevronRight
								className={cn(
									"size-3 transition-transform duration-200",
									expanded && "rotate-90",
								)}
							/>
							{expanded ? "Show less" : "Click to expand"}
						</span>
					) : null}
				</button>
			) : null}
		</div>
	);
}

interface Turn {
	id: string;
	prompt?: UserTextItem;
	items: TimelineItem[];
}

/**
 * Group the flat item list into turns, each starting at a user prompt. Work
 * that arrives before any prompt (a resumed transcript can start mid-stream)
 * forms a leading turn with no prompt of its own.
 */
function splitTurns(items: TimelineItem[]): Turn[] {
	const turns: Turn[] = [];
	let current: Turn = { id: "turn-0", items: [] };
	for (const item of items) {
		if (item.kind === "user") {
			if (current.prompt || current.items.length > 0) turns.push(current);
			current = { id: item.id, prompt: item, items: [] };
			continue;
		}
		current.items.push(item);
	}
	if (current.prompt || current.items.length > 0) turns.push(current);
	return turns;
}

export function SessionTimelineView({
	timeline,
	navigationHost,
	onInterrupt,
	sessionKey,
	scrollRef,
	followingRef,
	onBeforeRevealHistory,
}: {
	timeline: SessionTimeline;
	navigationHost?: HTMLElement | null;
	sessionKey?: string;
	scrollRef?: RefObject<HTMLElement | null>;
	followingRef?: RefObject<boolean>;
	onBeforeRevealHistory?: () => void;
	/**
	 * Stop the running turn from the status line, the way the reference does.
	 *
	 * The inline composer has no Stop button — it is one row with no toolbar —
	 * so the affordance moves to the line that is already telling you a turn is
	 * running. Optional, because the panel composer still carries its own and
	 * does not need a second one.
	 */
	onInterrupt?: () => void;
}) {
	const contentRef = useRef<HTMLDivElement>(null);
	const { statusLine, toolSummaries } = useSkinTokens();
	const conversation = useClaudeLayout(
		(state) => state.layout === "conversation",
	);
	/*
	 * Derived once per items change, not once per render.
	 *
	 * These three walk the whole conversation. They used to run on every render
	 * — including every render caused by a token arriving — and each rebuilt the
	 * objects the rows below take as props, so nothing downstream could be
	 * memoized even in principle. Keyed on `timeline.items`, which `applyEvent`
	 * only replaces when the transcript actually changes.
	 */
	const { topLevel, groups } = useMemo(
		() => groupSubagents(timeline.items),
		[timeline.items],
	);
	const showRecovery = Boolean(timeline.usageRecovery && sessionKey);
	const turnRecovery = sessionKey ? timeline.turnRecovery : undefined;
	const visibleItems = useMemo(
		() => itemsWithRecoveryCard(topLevel, showRecovery, turnRecovery),
		[topLevel, showRecovery, turnRecovery],
	);
	const history = useTranscriptWindow({
		items: visibleItems,
		sessionKey: sessionKey ?? timeline.header?.sessionId,
		scrollRef,
		followingRef,
		onBeforeReveal: onBeforeRevealHistory,
	});
	const turns = useMemo(() => splitTurns(history.items), [history.items]);
	// NOT memoized on items: the drafts list is what changes while a reply
	// streams, and it is a handful of ids rather than a walk of the transcript.
	const drafts = useMemo(
		() => new Set(timeline.drafts.map((d) => d.id)),
		[timeline.drafts],
	);

	// The counter measures the whole turn, not the current gap in it. Held in a
	// ref and stamped on the idle→streaming edge, so it survives the working line
	// disappearing and coming back while text streams in between tool calls.
	const turnStartRef = useRef(Date.now());
	const wasStreamingRef = useRef(false);
	const streaming = timeline.status === "streaming";
	if (streaming && !wasStreamingRef.current) turnStartRef.current = Date.now();
	wasStreamingRef.current = streaming;
	const turnStartedAt = turnStartRef.current;

	function renderConversation(
		items: TimelineItem[],
		active: boolean,
	): React.ReactNode {
		const visible = conversationItems(items);
		const lastResponseOrTool = visible.findLastIndex(
			(item) => item.kind === "text" || item.kind === "tool",
		);
		return visible.map((item, index) =>
			renderItem(item, active, index < lastResponseOrTool),
		);
	}

	function renderItem(
		item: TimelineItem,
		active = false,
		commentary = false,
	): React.ReactNode {
		if (conversation && item.kind === "result" && item.isError) {
			return (
				<div key={item.id} className="codex-error">
					<span>{item.result?.trim() || "Run failed"}</span>
					{item.at !== undefined && <MessageTime at={item.at} />}
				</div>
			);
		}
		if (conversation && item.kind === "text") {
			return (
				<ConversationMessage
					key={item.id}
					id={item.id}
					text={item.text}
					at={item.at}
					commentary={commentary}
				/>
			);
		}
		if (conversation && (item.kind === "tool" || item.kind === "thinking")) {
			const nested =
				item.kind === "tool" ? groups.get(item.toolUseId) : undefined;
			return (
				<ClaudeActivityRow key={item.id} item={item} active={active}>
					{item.kind === "tool" &&
						EDIT_TOOLS.has(item.name) &&
						item.status !== "error" &&
						item.status !== "interrupted" && <DiffPanel item={item} />}
					{nested?.length ? (
						<div className="codex-group-rows">
							{renderConversation(nested, active)}
						</div>
					) : null}
				</ClaudeActivityRow>
			);
		}
		const children =
			item.kind === "tool" ? groups.get(item.toolUseId) : undefined;
		return (
			<TimelineItemRow
				key={item.id}
				item={item}
				subagentChildren={children}
				subagentDrafts={children ? drafts : undefined}
				streaming={drafts.has(item.id)}
			/>
		);
	}

	return (
		<div
			ref={contentRef}
			data-claude-layout={conversation ? "conversation" : "editor"}
			className={cn(
				conversation
					? "codex-transcript w-full min-w-0"
					: "flex w-full min-w-0 flex-col px-4 py-4",
			)}
		>
			{conversation &&
				navigationHost &&
				scrollRef &&
				createPortal(
					<ConversationNavigation
						items={history.items}
						scroll={scrollRef}
						content={contentRef}
						onNavigate={() => {
							if (followingRef) followingRef.current = false;
						}}
						onEarlier={history.hasEarlier ? history.loadEarlier : undefined}
					/>,
					navigationHost,
				)}
			{history.hasEarlier && (
				<button
					type="button"
					onClick={history.loadEarlier}
					className={
						conversation
							? "codex-earlier"
							: "mb-4 w-full rounded-md py-2 text-center text-xs text-muted-foreground transition-colors hover:bg-accent/40 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
					}
				>
					Load earlier messages
				</button>
			)}
			{turns.map((turn, index) => (
				<div
					key={turn.id}
					className={conversation ? "codex-turn" : cn(index > 0 && "mt-6")}
				>
					{turn.prompt &&
						(conversation ? (
							<ConversationMessage
								id={turn.prompt.id}
								text={turn.prompt.text}
								user
								at={turn.prompt.at}
								attachments={
									turn.prompt.attachments?.length ? (
										<div className="codex-message-images">
											{turn.prompt.attachments.map((attachment, i) => (
												<ImageChip
													key={`${attachment.name}-${i}`}
													attachment={attachment}
												/>
											))}
										</div>
									) : undefined
								}
							/>
						) : (
							<PinnedPrompt prompt={turn.prompt} />
						))}
					{turn.items.length > 0 ? (
						/*
						 * gap-2 rather than gap-3. Vertical air is the scarcest thing in
						 * this pane — every pixel between calls is a pixel not showing
						 * what the agent is doing — and the status dots already separate
						 * one call from the next without needing space to do it.
						 */
						<div
							className={conversation ? "min-w-0" : "mt-2 flex flex-col gap-2"}
						>
							{conversation
								? renderConversation(
										turn.items,
										streaming && index === turns.length - 1,
									)
								: foldRuns(turn.items, toolSummaries, groups, drafts).map(
										(entry) =>
											entry.kind === "fold" ? (
												<FoldedTools key={entry.id} items={entry.items} />
											) : (
												renderItem(entry.item)
											),
									)}
						</div>
					) : null}
				</div>
			))}
			{/*
			 * The working line trails the conversation for the WHOLE time a turn is
			 * running, including while text is streaming.
			 *
			 * It used to hide itself whenever a draft was arriving, on the theory
			 * that streaming text is its own motion and two indicators read as two
			 * things. In use that was worse: the line vanished and reappeared
			 * several times per turn, and because the elapsed counter only shows
			 * while the line does, the number appeared to jump around at random.
			 * One indicator that stays put for the whole turn answers "is it still
			 * going, and for how long" continuously, which is the only question
			 * being asked.
			 */}
			{!conversation && streaming ? (
				<div className={cn("flex items-baseline", turns.length > 0 && "mt-3")}>
					<WorkingIndicator
						startedAt={turnStartedAt}
						className="min-w-0 flex-1 pl-8"
					/>
					{statusLine === "rich" && onInterrupt ? (
						/*
						 * `[stop]`, in the reference's own shape: dim mono at the right
						 * end of the working line, brackets and all. It reads as part of
						 * the status rather than as a button parked next to it, which is
						 * the point — the thing telling you a turn is running is the
						 * natural place to end it.
						 */
						<button
							type="button"
							onClick={onInterrupt}
							className="shrink-0 font-mono text-[10.5px] text-muted-foreground/45 transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
						>
							[stop]
						</button>
					) : null}
				</div>
			) : null}
		</div>
	);
}
