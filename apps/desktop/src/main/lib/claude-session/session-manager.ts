/**
 * Main-process registry of live Claude Code sessions, keyed by pane id.
 *
 * Owns the `ClaudeSessionTransport` instances (which spawn the real `claude`
 * binary) and re-emits their events on per-key channels so the trpc
 * `claudeSession.stream` subscription can forward them to the renderer. A
 * module singleton — one per main process.
 *
 * It also keeps a REPLAY BUFFER per session. The renderer's pane unmounts every
 * time you switch tabs, so the timeline can't live only in React state — main
 * is the source of truth. A new subscriber gets the whole conversation replayed
 * before any live event, which is what makes a session survive tab switches and
 * window reloads. Only timeline-bearing events are buffered (the SSE
 * `stream_event` deltas and transient status/hook pings are forwarded live but
 * never stored, or a long session would balloon into tens of thousands of
 * objects).
 */
import { EventEmitter } from "node:events";
import { join } from "node:path";
import {
	acquireSessionLock,
	listHeldSessionIds,
	releaseSessionLock,
} from "@superset/shared/session-lock";
import type {
	ClaudeStreamEvent,
	LocalNoticeEvent,
	UserImagePayload,
} from "shared/claude-session/events";
import { isCompactionStatus } from "shared/claude-session/events";
import {
	fastAcknowledgement,
	isFastCommandReply,
	reportedClaudeSpeed,
} from "shared/claude-session/fast-mode";
import { isInterruptMarker } from "shared/claude-session/interruption";
import { isSyntheticUserTurn } from "shared/claude-session/synthetic-user-turn";
import { claudeUsageLimit } from "shared/claude-session/usage-limit";
import { chatImageSchema, MAX_CHAT_IMAGES } from "shared/image-attachments";
import { USAGE_CONTINUE_MESSAGE } from "shared/usage-recovery";
import { z } from "zod";
import { SUPERSET_HOME_DIR } from "../app-environment";
import { computerUseService } from "../computer-use/service";
import { assertCanWrite } from "../linked-devices/continuation/write-guard";
import { ClaudeTurnNotifications } from "../notifications/claude-turn-notifications";
import { sessionEvents } from "../notifications/session-events";
import { sessionNames } from "../session-names";
import { UsageRecovery } from "../usage-recovery/usage-recovery";
import { CompactionGuard } from "./compaction-guard";
import { getSessionCost, recordSessionCost } from "./cost-store";
import { QuietEffortUpdates } from "./quiet-effort";
import { ClaudeNotInstalledError } from "./resolve-native";
import { resolveResumeClaim } from "./resume-claim";
import { canResumeUnderConfigDir } from "./transcript";
import { type ClaudeSessionOptions, ClaudeSessionTransport } from "./transport";
import {
	readProfileQuotaReset,
	refreshProfileUsage,
	scheduleProfileUsageRefresh,
} from "./usage-refresh";

/**
 * Where cross-process claims on a session id live. Under SUPERSET_HOME_DIR
 * rather than a path of our own because the host service inherits that env var,
 * so both processes resolve the same directory without being told about each
 * other. See `session-lock.ts` for why this is a file and not an RPC.
 */
const SESSION_LOCK_DIR = join(SUPERSET_HOME_DIR, "session-locks");

/** Identifies this process in a lock file. */
const LOCK_HOLDER = { pid: process.pid, kind: "pane" } as const;

export interface SessionExitInfo {
	code: number | null;
	signal: NodeJS.Signals | null;
}

/** How many stderr lines to keep as context for a failure notice. */
const STDERR_CONTEXT_LINES = 8;

/** Hard ceiling on buffered events per session (oldest dropped first). */
const MAX_BUFFERED_EVENTS = 10_000;

/** Keep durable messages and measured thought boundaries, without retaining token deltas. */
function isReplayable(
	event: ClaudeStreamEvent,
	openThoughts: Set<string>,
): boolean {
	if (event.type === "system")
		return (
			event.subtype === "init" ||
			event.subtype === "compact_boundary" ||
			isCompactionStatus(event)
		);
	if (event.type === "result" && !event.parent_tool_use_id)
		openThoughts.clear();
	if (event.type !== "stream_event") return true;
	const inner = event.event;
	if (!inner) return false;
	if (
		inner.type === "content_block_start" ||
		inner.type === "content_block_stop"
	) {
		const block = `${event.parent_tool_use_id ?? "main"}:${inner.index}`;
		if (inner.type === "content_block_stop") return openThoughts.delete(block);
		if (inner.content_block.type === "thinking") {
			openThoughts.add(block);
			return true;
		}
		openThoughts.delete(block);
	}
	// An unsolicited turn can begin before there's a user message to replay.
	return (
		event.turnStartedAt !== undefined &&
		(inner.type === "message_start" || inner.type === "content_block_start")
	);
}

/**
 * A local slash command answers in well under a second — it never reaches the
 * API. If nothing has come back by now, something is wrong and the capture must
 * let go rather than keep swallowing the session's output.
 */
const CAPTURE_TIMEOUT_MS = 8_000;

/**
 * While a capture is open, these events belong to the command being captured and
 * must not reach the timeline. `system` is deliberately absent: init and friends
 * describe the session itself, not the reply, and dropping them would lose state.
 */
function isCapturedEventType(event: ClaudeStreamEvent): boolean {
	return (
		event.type === "assistant" ||
		event.type === "user" ||
		event.type === "stream_event" ||
		event.type === "result"
	);
}

interface PendingCapture {
	command: string;
	settle: (text: string | null) => void;
	timer: ReturnType<typeof setTimeout>;
}

export class ClaudeSessionManager extends EventEmitter {
	constructor(
		private createTransport = (options: ClaudeSessionOptions) =>
			new ClaudeSessionTransport(options),
	) {
		super();
	}
	private options = new Map<string, ClaudeSessionOptions>();
	private efforts = new Map<string, string>();
	private quietEfforts = new Map<string, QuietEffortUpdates>();
	readonly usageRecovery: UsageRecovery = new UsageRecovery({
		changed: (key, recovery) => {
			sessionEvents.usageBlocked(key, Boolean(recovery));
			const event: ClaudeStreamEvent = {
				type: "local_usage_recovery",
				recovery,
			};
			const buffer = this.buffers.get(key);
			if (buffer) {
				// One current snapshot, so reopening a pane never replays old schedules.
				this.buffers.set(
					key,
					buffer.filter((e) => e.type !== "local_usage_recovery"),
				);
				this.record(key, event);
			}
			this.emit(`event:${key}`, event);
		},
		resume: (key, message = USAGE_CONTINUE_MESSAGE) =>
			this.resumeTurn(
				key,
				message,
				() => this.usageRecovery.isContinuing(key),
				true,
			),
		reset: async (key) => {
			const configDir = this.options.get(key)?.configDir;
			if (!configDir) return null;
			await refreshProfileUsage(configDir);
			return readProfileQuotaReset(configDir);
		},
	});

	private manualContinuations = new Map<string, symbol>();

	async continueStoppedTurn(key: string): Promise<void> {
		if (this.usageRecovery.get(key))
			throw new Error("Use the usage limit controls to continue.");
		if (this.manualContinuations.has(key))
			throw new Error("This conversation is already reconnecting.");
		const attempt = Symbol();
		this.manualContinuations.set(key, attempt);
		try {
			await this.resumeTurn(
				key,
				"Continue from where you stopped. Check the current state first and pick up the unfinished work.",
				() =>
					this.manualContinuations.get(key) === attempt &&
					!this.usageRecovery.get(key),
				false,
			);
		} finally {
			if (this.manualContinuations.get(key) === attempt)
				this.manualContinuations.delete(key);
		}
	}

	private async resumeTurn(
		key: string,
		message: string,
		stillCurrent: () => boolean,
		quota: boolean,
	): Promise<void> {
		if (this.turnStarts.has(key) || this.captures.has(key))
			throw new Error(
				"Wait for the current turn or settings change to finish before continuing.",
			);
		const permissions = this.buffers
			.get(key)
			?.findLast((e) => e.type === "local_permissions");
		if (
			permissions?.type === "local_permissions" &&
			permissions.requests.length
		)
			throw new Error(
				"Answer or dismiss the pending question before continuing.",
			);
		if (!this.isRunning(key)) {
			const options = this.options.get(key);
			const sessionId = this.sessionIds.get(key);
			if (!options || !sessionId)
				throw new Error("Reopen this saved conversation before continuing.");
			await new Promise<void>((resolve, reject) => {
				const cleanup = () => {
					clearTimeout(timer);
					this.off(`event:${key}`, ready);
					this.off(`exit:${key}`, exited);
				};
				const ready = (event: ClaudeStreamEvent) => {
					if (event.type === "system" && event.subtype === "init") {
						cleanup();
						resolve();
					} else if (event.type === "local_notice" && event.fatal) {
						cleanup();
						reject(new Error(event.text));
					}
				};
				const exited = () => {
					cleanup();
					reject(
						new Error(
							"Claude disconnected before continuing. Your conversation is saved.",
						),
					);
				};
				const timer = setTimeout(() => {
					cleanup();
					reject(
						new Error(
							"Claude did not reconnect in time. Try Continue session again.",
						),
					);
				}, 30_000);
				this.on(`event:${key}`, ready);
				this.on(`exit:${key}`, exited);
				try {
					this.start(
						key,
						{ ...options, resumeSessionId: sessionId, forkSession: false },
						true,
					);
				} catch (error) {
					cleanup();
					reject(error);
				}
			});
			if (this.sessionIds.get(key) !== sessionId)
				throw new Error("The reconnected Claude conversation changed.");
			if (!stillCurrent()) throw new Error("Continuation canceled.");
			const effort = this.efforts.get(key);
			if (effort) this.send(key, `/effort ${effort}`, true);
		}
		if (!stillCurrent()) throw new Error("Continuation canceled.");
		this.send(key, message, false, [], quota);
	}

	private readonly contexts = new Map<
		string,
		{ cwd: string; workspaceId?: string }
	>();
	private readonly sessions = new Map<string, ClaudeSessionTransport>();
	private readonly buffers = new Map<string, ClaudeStreamEvent[]>();
	/** Live claude session id per key, learned from each session's init event. */
	private readonly sessionIds = new Map<string, string>();
	/** Recent stderr per key, kept only to explain a failure. */
	private readonly stderr = new Map<string, string[]>();
	/** Commands whose reply is being diverted away from the timeline. */
	private readonly captures = new Map<string, PendingCapture>();
	/**
	 * Original wall-clock start for each pane's active turn, shared by all of its views.
	 *
	 * A capture opened mid-turn would swallow THAT turn's reply — the events it
	 * diverts are the same ones a real answer arrives on. The conversation would
	 * silently lose a response and the panel would render the turn's text as if
	 * it were the command's. Both halves wrong, neither loud.
	 */
	private readonly turnStarts = new Map<string, number>();
	/**
	 * Last `total_cost_usd` reported by the CURRENT process for each pane key.
	 * The CLI's figure is cumulative within one process and restarts at zero in
	 * the next, so it is only usable as a delta against this.
	 */
	private readonly costThisRun = new Map<string, number>();
	private seq = 0;
	private turnNotifications = new ClaudeTurnNotifications(sessionEvents);

	/** Put a line of our own explanation into the session's transcript. */
	private notice(
		key: string,
		text: string,
		fatal = false,
		cause?: LocalNoticeEvent["cause"],
	): void {
		const event: ClaudeStreamEvent = {
			type: "local_notice",
			id: `n-${key}-${this.seq++}`,
			text,
			...(fatal ? { fatal: true } : {}),
			...(cause ? { cause } : {}),
		};
		if (!this.buffers.has(key)) this.buffers.set(key, []);
		this.record(key, event);
		this.emit(`event:${key}`, event);
	}

	/**
	 * Drop this key's cross-process claim, if it is still ours to drop.
	 *
	 * The guard against releasing another process's lock lives in
	 * `releaseSessionLock`, but it cannot see a same-pid conflict: if this key
	 * exited and a DIFFERENT live pane here has since taken the id, a late
	 * release would unlock a session that is actively writing. Hence the sweep.
	 */
	private releaseLockFor(key: string): void {
		const sessionId = this.sessionIds.get(key);
		if (!sessionId) return;
		for (const [otherKey, id] of this.sessionIds) {
			if (otherKey === key) continue;
			if (id !== sessionId) continue;
			if (this.sessions.has(otherKey)) return;
		}
		releaseSessionLock(SESSION_LOCK_DIR, sessionId, LOCK_HOLDER.pid);
	}

	/** Spawn a session for `key`. No-op if one already exists for that key. */
	start(key: string, opts: ClaudeSessionOptions, strictResume = false): void {
		if (this.sessions.has(key)) return;
		/*
		 * A `/swap` onto an account that cannot see this session's transcript.
		 *
		 * `--resume <id>` reads `<configDir>/projects`, so an account with its own
		 * store has no such file and the CLI EXITS. The pane would then report
		 * "Claude exited with code 1" for what is really a swap onto an account
		 * that has never met this conversation — a crash notice for a normal
		 * situation, and no obvious way back.
		 *
		 * So: drop the resume and say what happened. The transcript stays on
		 * screen either way (it is already in the replay buffer), and the user
		 * finds out here rather than from an exit code.
		 */
		if (opts.resumeSessionId && opts.configDir) {
			if (!canResumeUnderConfigDir(opts.configDir, opts.resumeSessionId)) {
				if (strictResume)
					throw new Error(
						"This account cannot find the saved conversation. Reopen it from Recent sessions before continuing.",
					);
				this.notice(
					key,
					"This account keeps its own session history and has no copy of this conversation, so it starts a new session. What is above stays here; the new account picks up from your next message.",
				);
				opts = { ...opts, resumeSessionId: undefined, forkSession: undefined };
			}
		}

		// Two writers on one session id silently destroy the newer copy's
		// transcript — it has happened twice. Ownership is claimed HERE, on
		// intent, not when init reports an id: init is a second or two away, and
		// two panes resuming the same id inside that window would both pass.
		// Take the cross-process claim FIRST, because acquiring is atomic and
		// merely reading is not: between a read and a spawn, the host service
		// could take the same id. A refusal then feeds the decision below, so
		// resolveResumeClaim stays the single place that decides.
		//
		// Re-entrant within this process, so a second pane on the same id still
		// gets `ok` here and is caught by the local check instead — which is the
		// better outcome, since that one can name the pane holding it.
		const externallyHeld = new Set<string>();
		if (opts.resumeSessionId) {
			const lock = acquireSessionLock(
				SESSION_LOCK_DIR,
				opts.resumeSessionId,
				LOCK_HOLDER,
			);
			if (!lock.ok) externallyHeld.add(opts.resumeSessionId);
		}
		const { claim, blockedBy, blockedByExternal } = resolveResumeClaim(
			key,
			opts.resumeSessionId,
			this.sessionIds,
			(other) => this.sessions.has(other),
			externallyHeld,
		);
		// Blocked means the id is live elsewhere. Fork rather than start fresh:
		// the conversation still carries over, but into a new session id, so the
		// two writers can't overwrite each other's transcript.
		const blocked = Boolean(blockedBy) || blockedByExternal === true;
		if (blocked && strictResume)
			throw new Error(
				"This conversation is open in another pane. Continue there instead.",
			);
		const options = blocked ? { ...opts, forkSession: true } : opts;
		// Only announce a live process once all strict resume checks pass.
		this.quietEfforts.set(key, new QuietEffortUpdates());
		this.contexts.set(key, { cwd: opts.cwd, workspaceId: opts.workspaceId });
		sessionEvents.open(key, "claude", opts.workspaceId);
		this.turnNotifications.clear(key);
		this.options.set(key, options);
		sessionNames.open(
			{
				provider: "claude",
				key,
				id: options.forkSession ? undefined : options.resumeSessionId,
			},
			!options.skipAutoTitle &&
				(!options.resumeSessionId || !!options.forkSession),
		);
		// A fork's real id is only known at init, so claim nothing until then.
		if (claim) this.sessionIds.set(key, claim);
		else this.sessionIds.delete(key);
		if (blockedBy) {
			this.notice(
				key,
				"That session is already open in another pane, so this opened a forked copy under a new session id. Both keep their own transcript.",
			);
		} else if (blockedByExternal) {
			// Deliberately does not say "pane" — the holder is an agent session
			// running outside this window, and telling someone to go close a tab
			// they can't find is worse than saying nothing.
			this.notice(
				key,
				"That session is already running elsewhere, so this opened a forked copy under a new session id. Both keep their own transcript.",
			);
		}

		const transport = this.createTransport({
			...options,
			sessionKey: key,
		});
		// A replaced transport can still flush output on its way out. Every
		// handler checks it's the CURRENT one for this key, so a dying process
		// can't emit into — or worse, deregister — its successor.
		const isCurrent = () => this.sessions.get(key) === transport;
		const compactionGuard = new CompactionGuard();
		const openThoughts = new Set<string>();
		transport.on("event", (event: ClaudeStreamEvent) => {
			if (!isCurrent()) return;
			// Ask Claude Code for account-wide data rather than guessing from a
			// rate-limit event that could refer to just one model.
			if (
				options.configDir &&
				((event.type === "rate_limit_event" &&
					event.rate_limit_info?.status !== "rejected") ||
					(event.type === "result" &&
						!event.parent_tool_use_id &&
						event.num_turns > 0))
			) {
				scheduleProfileUsageRefresh(options.configDir);
			}
			// Keep model-only handoffs out of IPC and the replay buffer. The
			// native CLI already owns the conversation and its saved summary.
			if (
				event.type === "user" &&
				event.isSynthetic &&
				isSyntheticUserTurn(event) &&
				!isInterruptMarker(event)
			)
				return;
			if (compactionGuard.observe(event)) {
				// Stop the runaway process; keep the transcript, session id and replay buffer.
				// Deregister first so late result events cannot restart queued work.
				this.sessions.delete(key);
				transport.dispose();
				this.turnStarts.delete(key);
				this.resolveCapture(key, null);
				this.releaseLockFor(key);
				this.turnNotifications.clear(key);
				sessionEvents.status(key, "error");
				this.notice(
					key,
					"Claude stopped after three automatic compactions within ten minutes to prevent a compaction loop. Your conversation is preserved. In Settings → Agents → Claude, increase the compaction window or turn automatic compaction off, then reopen this session to continue.",
					true,
				);
				this.emit(`exit:${key}`, { code: null, signal: null });
				return;
			}
			if (event.type === "system" && event.subtype === "init") {
				this.sessionIds.set(key, event.session_id);
				sessionNames.bind("claude", key, event.session_id);
				sessionEvents.bind(key, event.session_id);
				// A fresh session's id — and a fork's — is only knowable here, so
				// this is the only chance to claim it. Unconditional because the id
				// is newly minted: nothing else can hold it, and a refusal would
				// arrive too late to act on anyway, the process is already running.
				acquireSessionLock(SESSION_LOCK_DIR, event.session_id, LOCK_HOLDER);
				// A fresh process starts its cost count at zero, so deltas must be
				// measured from zero again.
				this.costThisRun.set(key, 0);
			}
			// An automatic preference acknowledgement is not an agent reply or a
			// completed turn. Filter before costs, busy state, notifications/replay.
			if (
				!this.captures.get(key)?.command.startsWith("/effort") &&
				this.quietEfforts.get(key)?.consume(event)
			)
				return;
			const capture = this.captures.get(key);
			const capturingSpeed =
				capture && /^\/fast (on|off)$/.test(capture.command);
			const reportedSpeed = reportedClaudeSpeed(event);
			if (reportedSpeed !== undefined) options.fast = reportedSpeed;
			if (capturingSpeed && isFastCommandReply(event)) {
				if (event.type === "result") this.resolveCapture(key, event.result);
				return;
			}
			if (event.type === "result") {
				this.accrueCost(key, event.total_cost_usd);
			}
			// Track turn state BEFORE the capture branch, which returns early: a
			// capture that ate the result must still leave the session idle.
			if (event.type === "assistant" || event.type === "stream_event") {
				if (
					event.type === "assistant" ||
					!this.turnStarts.has(key) ||
					(event.event?.type === "content_block_start" &&
						event.event.content_block?.type === "thinking")
				) {
					event.turnStartedAt = this.beginTurn(key);
				}
			} else if (event.type === "result" && !event.parent_tool_use_id) {
				this.turnStarts.delete(key);
			}

			// A captured command's reply is answered into a panel, so it must not
			// reach the timeline OR the replay buffer — otherwise reopening the tab
			// would repaint output the user never saw as chat.
			if (capture && !capturingSpeed && isCapturedEventType(event)) {
				if (event.type === "result") {
					this.resolveCapture(
						key,
						typeof event.result === "string" ? event.result : null,
					);
				}
				return;
			}
			const quota = claudeUsageLimit(event);
			if (
				event.type === "result" &&
				!event.parent_tool_use_id &&
				(event.num_turns !== 0 || event.is_error)
			)
				void computerUseService.pause(`claude:${key}`);
			if (quota) {
				this.usageRecovery.block(key, quota.message, quota.resetAt);
				void this.usageRecovery.refresh(key).catch(() => {});
			}
			this.turnNotifications.event(key, event);
			if (isReplayable(event, openThoughts)) this.record(key, event);
			this.emit(`event:${key}`, event);
		});
		transport.on("stderr", (line: string) => {
			if (!isCurrent()) return;
			// Kept as context for a failure, not shown line by line — claude writes
			// plenty of stderr in normal operation.
			const recent = this.stderr.get(key) ?? [];
			recent.push(line);
			if (recent.length > STDERR_CONTEXT_LINES) recent.shift();
			this.stderr.set(key, recent);
			this.emit(`stderr:${key}`, line);
		});
		transport.on("exit", (info: SessionExitInfo) => {
			if (!isCurrent()) return;
			this.turnStarts.delete(key);
			this.turnNotifications.clear(key);
			sessionEvents.status(key, info.code ? "error" : "idle");
			this.emit(`exit:${key}`, info);
			this.sessions.delete(key);
			// Nothing is writing this transcript any more, so stop claiming it.
			// The id stays in `sessionIds` for the pane to display and re-resume;
			// resuming takes the lock again.
			this.releaseLockFor(key);
			// A clean exit is just the end of a session. Anything else died on us,
			// and saying so beats leaving the pane on a spinner forever.
			if (info.code !== 0 && info.code !== null) {
				this.notice(
					key,
					`Claude exited with code ${info.code}.${this.stderrContext(key)}`,
					true,
					"process-exit",
				);
			}
			// Keep the buffer: the pane should still show the finished transcript.
		});
		transport.on("error", (err: Error) => {
			if (!isCurrent()) return;
			this.turnStarts.delete(key);
			this.turnNotifications.clear(key);
			sessionEvents.status(key, "error");
			this.emit(`error:${key}`, err);
			// Spawn failures land here — a preset pointing at a binary that isn't
			// there is the likely cause, and it's invisible without this.
			this.notice(
				key,
				`Couldn't start Claude: ${err.message}${this.stderrContext(key)}`,
				true,
				err instanceof ClaudeNotInstalledError ? "missing-cli" : undefined,
			);
			transport.dispose();
			this.sessions.delete(key);
			this.releaseLockFor(key);
		});
		this.turnStarts.delete(key);
		this.sessions.set(key, transport);
		if (!this.buffers.has(key)) this.buffers.set(key, []);
		if (this.usageRecovery.get(key)) sessionEvents.usageBlocked(key, true);
		transport.start();
		if (this.sessions.get(key) === transport)
			this.emit(`mode:${key}`, {
				type: "linked_mode",
				mode: options.permissionMode ?? "manual",
			});
	}

	/** A paired device selects a preset only. All launch options and the
	 * conversation binding come from the existing desktop process. */
	setLinkedMode(
		key: string,
		mode: NonNullable<ClaudeSessionOptions["permissionMode"]>,
	) {
		const options = this.options.get(key);
		const current = this.sessions.get(key);
		const sessionId = this.sessionIds.get(key);
		assertCanWrite(key, "claude", sessionId);
		if (
			!current?.isRunning ||
			!options ||
			this.isBusy(key) ||
			this.captures.has(key) ||
			this.manualContinuations.has(key) ||
			this.usageRecovery.get(key)?.autoContinue ||
			this.usageRecovery.isContinuing(key)
		)
			throw new Error(
				"Wait for Claude to be idle before changing permissions.",
			);
		const pending = this.buffers
			.get(key)
			?.findLast((e) => e.type === "local_permissions");
		if (pending?.type === "local_permissions" && pending.requests.length)
			throw new Error("Answer the pending Claude request first.");
		// Some CLI versions announce an id at initialization but do not
		// create a transcript until the first prompt. Only such a pristine
		// pane may be restarted without a saved conversation.
		const empty =
			!options.resumeSessionId &&
			!options.forkSession &&
			this.getBufferedEvents(key).every(
				(event) => event.type === "system" && event.subtype === "init",
			);
		const resumeSessionId =
			sessionId &&
			(!options.configDir ||
				canResumeUnderConfigDir(options.configDir, sessionId))
				? sessionId
				: undefined;
		if (!resumeSessionId && !empty)
			throw new Error(
				"Claude cannot resume this conversation yet. Reopen it on the desktop.",
			);
		if (!resumeSessionId && sessionId) this.releaseLockFor(key);
		// Keep the old process available until strict resume validation succeeds.
		this.sessions.delete(key);
		try {
			this.start(
				key,
				{
					...options,
					resumeSessionId,
					forkSession: false,
					permissionMode: mode,
				},
				true,
			);
		} catch (error) {
			if (!this.sessions.has(key)) this.sessions.set(key, current);
			throw error;
		}
		current.dispose();
		const effort = this.getSessionEffort(key);
		if (effort) this.send(key, `/effort ${effort}`, true);
	}

	/**
	 * Respawn a session with new options, keeping its transcript.
	 *
	 * This is how a permission-mode change lands: the CLI has no slash command
	 * for it (a real `system/init` lists no `/permissions` or `/mode`), so the
	 * process has to restart. Pass the current session id as `resumeSessionId`
	 * and the conversation carries over — `--resume` loads the history silently
	 * rather than replaying it as events, so nothing duplicates in the timeline.
	 */
	restart(key: string, opts: ClaudeSessionOptions): void {
		this.manualContinuations.delete(key);
		this.usageRecovery.cancel(key);
		if (this.options.get(key)?.configDir !== opts.configDir)
			this.usageRecovery.forget(key);
		const existing = this.sessions.get(key);
		if (existing) {
			this.sessions.delete(key);
			existing.dispose();
		}
		this.start(key, opts);
	}

	/** The tail of stderr, formatted for a failure notice. */
	private stderrContext(key: string): string {
		const lines = (this.stderr.get(key) ?? [])
			.map((line) => line.trim())
			.filter(Boolean);
		if (lines.length === 0) return "";
		return `\n\n${lines.join("\n")}`;
	}

	/**
	 * Fold a result's reported cost into the conversation's persisted total.
	 *
	 * Done in main rather than the renderer because the number has to survive
	 * the pane, the window and the process. The CLI never writes cost to the
	 * transcript, so nothing else would remember it.
	 *
	 * A value below the previous one means a new process is reporting, so all of
	 * it is new spend. That is the backstop for an init we never saw.
	 */
	private accrueCost(key: string, reported: unknown): void {
		if (typeof reported !== "number" || !Number.isFinite(reported)) return;
		if (reported < 0) return;
		const sessionId = this.sessionIds.get(key);
		if (!sessionId) return;
		const previous = this.costThisRun.get(key) ?? 0;
		const delta = reported >= previous ? reported - previous : reported;
		this.costThisRun.set(key, reported);
		if (delta <= 0) return;
		recordSessionCost(sessionId, getSessionCost(sessionId) + delta);
	}

	private beginTurn(key: string, sentAt?: number): number {
		const previous = this.turnStarts.get(key);
		if (previous !== undefined) return previous;
		const startedAt = sentAt ?? Date.now();
		this.turnStarts.set(key, startedAt);
		return startedAt;
	}

	private record(key: string, event: ClaudeStreamEvent): void {
		const buffer = this.buffers.get(key);
		if (!buffer) return;
		buffer.push(event);
		if (buffer.length > MAX_BUFFERED_EVENTS) buffer.shift();
	}

	/**
	 * Write the user's prompt to the session and record it as a synthetic event,
	 * so it appears in the transcript on replay (the CLI never echoes it back).
	 * `silent` skips the echo — used for control messages the UI sends on the
	 * user's behalf (e.g. `/effort high`), which shouldn't look like something
	 * they typed.
	 */
	send(
		key: string,
		text: string,
		silent = false,
		images: UserImagePayload[] = [],
		usageContinuation = false,
		dismissQuestions = !silent,
	): void {
		assertCanWrite(key, "claude", this.getAttachment(key)?.sessionId);
		const transport = this.sessions.get(key);
		if (!transport)
			throw new Error(
				"This Claude session is disconnected. Reopen it before sending.",
			);

		const usable = z.array(chatImageSchema).max(MAX_CHAT_IMAGES).parse(images);

		const effort = /^\/effort\s+([\w-]+)$/.exec(text)?.[1];
		if (silent && effort && !this.captures.has(key)) {
			if (!this.quietEfforts.get(key)?.track(effort)) return;
		}
		const sentAt = Date.now();
		try {
			transport.sendUserMessage(text, usable, dismissQuestions);
		} catch (error) {
			if (silent && effort) this.quietEfforts.get(key)?.failed(effort);
			throw error;
		}
		if (effort) this.efforts.set(key, effort);
		if (effort && !silent) this.quietEfforts.get(key)?.manual(effort);
		if (!silent) {
			this.manualContinuations.delete(key);
			if (usageContinuation) this.usageRecovery.clear(key);
			else this.usageRecovery.forget(key);
			sessionNames.firstPrompt({ provider: "claude", key }, text);
			const event: ClaudeStreamEvent = {
				type: "local_user_message",
				id: `u-${key}-${this.seq++}`,
				text,
				at: sentAt,
				turnStartedAt: this.beginTurn(key, sentAt),
				// Descriptors only — the base64 never enters the replay buffer, which
				// lives for the whole session.
				...(usable.length
					? {
							attachments: usable.map(({ data: _data, ...rest }) => rest),
						}
					: {}),
			};
			this.turnNotifications.sent(key, event.id, text);
			this.record(key, event);
			this.emit(`event:${key}`, event);
		}
	}

	/** Close an open capture, handing the caller whatever came back. */
	private resolveCapture(key: string, text: string | null): void {
		const pending = this.captures.get(key);
		if (!pending) return;
		this.captures.delete(key);
		clearTimeout(pending.timer);
		const options = this.options.get(key);
		if (options && text) {
			const model = /^\/model\s+([\w.[\]-]+)$/.exec(pending.command)?.[1];
			if (model && /set model to/i.test(text)) {
				options.model = model;
				const event: ClaudeStreamEvent = { type: "local_model", model };
				this.record(key, event);
				this.emit(`event:${key}`, event);
			}
			const fast = /^\/fast (on|off)$/.exec(pending.command)?.[1];
			if (fast && fastAcknowledgement(text) === (fast === "on"))
				options.fast = fast === "on";
		}
		if (
			pending.command === "/fast on" &&
			text &&
			!fastAcknowledgement(text) &&
			/disabled by your organization/i.test(text) &&
			this.sessions.get(key)?.reportsSignedOut
		) {
			pending.settle(
				"Sign in to Claude for this pane, then try Fast mode again.",
			);
		} else {
			pending.settle(text);
		}
	}

	/**
	 * Run a LOCAL slash command in the live session and return its reply, without
	 * any of it appearing in the conversation.
	 *
	 * Only for commands the CLI answers itself (`/context`, `/model`, `/usage`) —
	 * they cost no turn, so this spends nothing. It has to run in the live session
	 * rather than a throwaway one because the answers are about THIS session: a
	 * one-shot `/context` reported 23.6k against a conversation actually at 377k.
	 *
	 * Refuses while another capture is open. Two overlapping captures would race
	 * for the same `result` event, and the loser would swallow a real turn's reply
	 * — the conversation silently losing a response is far worse than a panel
	 * failing to open.
	 */
	runCommand(key: string, command: string): Promise<string | null> {
		if (!this.sessions.has(key)) return Promise.resolve(null);
		if (this.captures.has(key)) return Promise.resolve(null);
		// Refuse mid-turn. Capturing here would divert the turn's own reply.
		if (this.turnStarts.has(key)) return Promise.resolve(null);

		return new Promise<string | null>((resolve) => {
			const timer = setTimeout(() => {
				this.resolveCapture(key, null);
			}, CAPTURE_TIMEOUT_MS);
			this.captures.set(key, { command, settle: resolve, timer });
			// Silent: the user didn't type this into the conversation, and the panel
			// is where the answer is going.
			try {
				this.send(key, command, true);
			} catch (error) {
				this.captures.delete(key);
				clearTimeout(timer);
				throw error;
			}
		});
	}

	interrupt(key: string): void {
		this.manualContinuations.delete(key);
		computerUseService.dismissRequest(`claude:${key}`);
		computerUseService.release(`claude:${key}`);
		this.usageRecovery.cancel(key);
		this.turnNotifications.clear(key);
		sessionEvents.status(key, "idle");
		this.sessions.get(key)?.interrupt();
	}

	answerPermission(
		key: string,
		id: string,
		allow: boolean,
		answers?: Record<string, string>,
	): void {
		const session = this.sessions.get(key);
		if (!session) throw new Error("This session is no longer running.");
		session.answerPermission(id, allow, answers);
	}

	/** Terminate and forget the session for `key`, transcript included. */
	stop(key: string): void {
		this.manualContinuations.delete(key);
		this.usageRecovery.forget(key);
		this.options.delete(key);
		this.efforts.delete(key);
		this.quietEfforts.delete(key);
		this.turnNotifications.clear(key);
		sessionEvents.close(key);
		// Let go of a capture before the process does: its caller is awaiting a
		// promise that nothing will ever settle once the transport is gone.
		this.resolveCapture(key, null);
		this.turnStarts.delete(key);
		this.buffers.delete(key);
		// Before the id is forgotten — releasing needs to know what it held.
		this.releaseLockFor(key);
		this.sessionIds.delete(key);
		this.stderr.delete(key);
		const transport = this.sessions.get(key);
		if (!transport) return;
		transport.dispose();
		this.sessions.delete(key);
	}

	isRunning(key: string): boolean {
		return this.sessions.get(key)?.isRunning ?? false;
	}

	getModels(key: string) {
		return this.sessions.get(key)?.getModels() ?? Promise.resolve([]);
	}

	isBusy(key: string): boolean {
		return this.turnStarts.has(key);
	}

	/** Everything a fresh subscriber needs to rebuild the timeline. */
	getBufferedEvents(key: string): ClaudeStreamEvent[] {
		return this.buffers.get(key) ?? [];
	}
	getContext(key: string) {
		return this.contexts.get(key);
	}
	getSessionMode(key: string) {
		return this.options.get(key)?.permissionMode;
	}
	getAttachment(key: string) {
		const options = this.options.get(key);
		if (!options || !this.hasSession(key)) return null;
		return {
			configDir: options.configDir,
			sessionId: this.sessionIds.get(key) ?? options.resumeSessionId,
			mode: options.permissionMode,
			effort: this.getSessionEffort(key),
		};
	}
	getSessionEffort(key: string) {
		return this.efforts.get(key);
	}

	/**
	 * Claude session ids currently owned by a live session pane. The recent-
	 * sessions list unions these with the host's terminal bindings so a session
	 * open here is never offered as a plain resume.
	 */
	getLiveSessionIds(): string[] {
		const ids = new Set<string>();
		for (const [key, id] of this.sessionIds) {
			if (this.sessions.has(key)) ids.add(id);
		}
		// The lock directory is already the union of every process's claims, so
		// an ACP session in the host service shows up here without it having to
		// expose anything. Advisory only — this feeds a list, while the guarantee
		// that two writers cannot both proceed lives in the atomic acquire.
		for (const id of listHeldSessionIds(SESSION_LOCK_DIR)) ids.add(id);
		return [...ids];
	}

	/** True once a session has been started for this key (even if it exited). */
	hasSession(key: string): boolean {
		return this.buffers.has(key);
	}

	/**
	 * Every session this process knows about, addressed by the KEY that
	 * `send`, `getBufferedEvents` and `isRunning` all take.
	 *
	 * Distinct from `getLiveSessionIds`, which returns Claude's own session ids
	 * — those are for the resume/liveness check and cannot be passed back into
	 * the methods above. Any surface that wants to both list and act needs this
	 * one; mixing them up produces a list where nothing can be opened.
	 */
	listSessions(): Array<{
		key: string;
		sessionId: string | null;
		running: boolean;
	}> {
		const sessions: Array<{
			key: string;
			sessionId: string | null;
			running: boolean;
		}> = [];
		for (const key of this.buffers.keys()) {
			sessions.push({
				key,
				sessionId: this.sessionIds.get(key) ?? null,
				running: this.isRunning(key),
			});
		}
		return sessions;
	}

	/** Tear everything down (app shutdown). */
	disposeAll(): void {
		this.manualContinuations.clear();
		this.usageRecovery.dispose();
		this.options.clear();
		this.efforts.clear();
		this.quietEfforts.clear();
		for (const key of this.sessions.keys()) {
			this.turnNotifications.clear(key);
			sessionEvents.close(key);
		}
		for (const transport of this.sessions.values()) transport.dispose();
		this.sessions.clear();
		// After `sessions.clear()`, so the same-pid sweep sees nothing as live
		// and every id this process claimed is actually let go. A lock left
		// behind here would be reclaimed on next launch by the stale-holder
		// path, but only after making the id look busy to the host service.
		for (const key of this.sessionIds.keys()) this.releaseLockFor(key);
		this.buffers.clear();
		this.sessionIds.clear();
		this.stderr.clear();
		this.removeAllListeners();
	}
}

export const claudeSessionManager = new ClaudeSessionManager();
