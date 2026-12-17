import { GEMINI_CLI_GUIDE } from "@superset/shared/gemini-terminal";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { usePresetIcon } from "renderer/assets/app-icons/preset-icons";
import { SessionWelcome } from "renderer/components/SessionWelcome";
import { electronTrpcClient } from "renderer/lib/trpc-client";
import type { GeminiSessionSnapshot } from "shared/gemini-session";
import { linkedPane } from "shared/linked-devices";
import { GeminiComposer } from "./components/GeminiComposer";
import { GeminiPermissionCard } from "./components/GeminiPermissionCard";
import { GeminiTimelineItem } from "./components/GeminiTimeline";
import { GeminiWorking } from "./components/GeminiWorking";
import { geminiDrafts, publishGeminiTitle } from "./pane-state";
import "../CodexSession/codex-session.css";
import "../SessionComposerControls/session-composer.css";
import "./gemini-session.css";

export interface GeminiSessionProps {
	workspaceId?: string;
	paneId: string;
	cwd: string;
	resumeSessionId?: string;
	isActive?: boolean;
	onSessionId: (id: string) => void;
}

export function GeminiSession({
	workspaceId,
	paneId,
	cwd,
	resumeSessionId,
	isActive,
	onSessionId,
}: GeminiSessionProps) {
	const [state, setState] = useState<GeminiSessionSnapshot | null>(null);
	const [error, setError] = useState("");
	const [retry, setRetry] = useState(0);
	const [visible, setVisible] = useState(60);
	const [draft, setDraft] = useState(
		() => geminiDrafts.get(paneId)?.text ?? "",
	);
	const input = useRef<HTMLTextAreaElement>(null);
	const scroller = useRef<HTMLDivElement>(null);
	const pinned = useRef(true);
	const savedHeight = useRef<number | null>(null);
	const onId = useRef(onSessionId);
	onId.current = onSessionId;
	const initialId = useRef(resumeSessionId);
	const icon = usePresetIcon("gemini");

	// biome-ignore lint/correctness/useExhaustiveDependencies: retry reconnects the same pane after a process failure.
	useEffect(() => {
		let active = true;
		let streamed = false;
		const subscription = electronTrpcClient.geminiSession.stream.subscribe(
			{ key: paneId },
			{
				onData: (next) => {
					if (active && next) {
						streamed = true;
						setState(next);
					}
				},
				onError: (e) => {
					if (active) setError(e.message);
				},
			},
		);
		if (!linkedPane(paneId))
			void electronTrpcClient.geminiSession.start
				.mutate({
					key: paneId,
					cwd,
					workspaceId,
					resumeSessionId: initialId.current,
				})
				.then((next) => {
					if (active && !streamed) setState(next);
				})
				.catch((e) => {
					if (active) setError(e.message);
				});
		return () => {
			active = false;
			subscription.unsubscribe();
		};
	}, [paneId, cwd, workspaceId, retry]);
	useEffect(() => {
		if (state?.sessionId) {
			initialId.current = state.sessionId;
			onId.current(state.sessionId);
		}
	}, [state?.sessionId]);
	useEffect(() => {
		if (state?.title) publishGeminiTitle(paneId, state.title);
	}, [paneId, state?.title]);
	const status = state?.status ?? "starting";
	const interactive = Boolean(
		state && ["idle", "working", "attention"].includes(status),
	);
	useEffect(() => {
		if (isActive && interactive) input.current?.focus({ preventScroll: true });
	}, [isActive, interactive]);
	// biome-ignore lint/correctness/useExhaustiveDependencies: measure after new content or an earlier-page reveal.
	useLayoutEffect(() => {
		const el = scroller.current;
		if (!el) return;
		if (savedHeight.current !== null) {
			el.scrollTop += el.scrollHeight - savedHeight.current;
			savedHeight.current = null;
		} else if (pinned.current) el.scrollTop = el.scrollHeight;
	}, [state, visible]);
	const items = state?.items ?? [];
	const empty = items.length === 0 && status === "idle";
	const setup = state?.setup === "install";
	const auth = status === "auth-required" || status === "signing-in";
	const waiting = status === "signing-in";
	const reconnect = () => {
		setError("");
		setRetry((n) => n + 1);
	};
	return (
		<section className="gemini-conversation" aria-label="Gemini conversation">
			<div
				ref={scroller}
				className="codex-transcript-scroll"
				onScroll={(e) => {
					const el = e.currentTarget;
					pinned.current =
						el.scrollHeight - el.scrollTop - el.clientHeight < 48;
				}}
			>
				{auth || setup ? (
					<div className="codex-transcript codex-transcript-empty">
						<div className="gemini-setup">
							{icon && <img src={icon} alt="Gemini" />}
							<h2>
								{setup
									? "Set up Gemini"
									: waiting
										? "Connecting to Google…"
										: "Connect your Google account"}
							</h2>
							<p>
								{setup
									? "Install Google Antigravity CLI to open this workspace with Gemini."
									: waiting
										? "Finish Google sign-in in your browser."
										: "Use the Gemini models included with your Google plan."}
							</p>
							{linkedPane(paneId) ? (
								<p>Finish setup on the desktop running this workspace.</p>
							) : setup ? (
								<>
									<a
										className="gemini-action"
										href={GEMINI_CLI_GUIDE}
										target="_blank"
										rel="noreferrer"
									>
										Get Antigravity CLI
									</a>
									<button
										type="button"
										className="gemini-action"
										onClick={reconnect}
									>
										Check again
									</button>
								</>
							) : (
								<button
									className="gemini-action"
									type="button"
									disabled={waiting}
									onClick={() => {
										setError("");
										void electronTrpcClient.geminiSession.signIn
											.mutate({ key: paneId })
											.catch((e) => setError(e.message));
									}}
								>
									Sign in with Google
								</button>
							)}
							{auth && state?.error && (
								<p role="alert" className="select-text cursor-text">
									{state.error}
								</p>
							)}
						</div>
					</div>
				) : (
					<div
						className={`codex-transcript ${empty || !state || status === "starting" ? "codex-transcript-empty" : ""}`}
					>
						{(empty || !state || status === "starting") && (
							<SessionWelcome
								provider="gemini"
								connecting={!state || status === "starting"}
								onSuggest={(text) => {
									setDraft(text);
									input.current?.focus();
								}}
							/>
						)}
						{items.length > visible && (
							<button
								className="codex-earlier"
								type="button"
								onClick={() => {
									savedHeight.current = scroller.current?.scrollHeight ?? null;
									pinned.current = false;
									setVisible((n) => n + 60);
								}}
							>
								Load earlier messages
							</button>
						)}
						{items.slice(-visible).map((item) => (
							<GeminiTimelineItem key={item.id} item={item} />
						))}
						{status === "working" && (
							<GeminiWorking startedAt={state?.turns.at(-1)?.startedAt} />
						)}
					</div>
				)}
			</div>
			{state?.permission && (
				<div className="codex-question-dock">
					<GeminiPermissionCard
						key={state.permission.id}
						sessionKey={paneId}
						request={state.permission}
					/>
				</div>
			)}
			{(error || (status === "offline" && !setup && state?.error)) && (
				<p role="alert" className="gemini-error select-text cursor-text">
					{error || state?.error}
				</p>
			)}
			{((status === "offline" && !setup) || (!state && error)) && (
				<div className="session-composer-area">
					<button type="button" className="gemini-action" onClick={reconnect}>
						Reconnect session
					</button>
				</div>
			)}
			{state && interactive && (
				<GeminiComposer
					key={paneId}
					paneId={paneId}
					session={state}
					input={input}
					draft={draft}
					setDraft={setDraft}
					onError={setError}
					onSend={() => {
						pinned.current = true;
					}}
				/>
			)}
		</section>
	);
}
