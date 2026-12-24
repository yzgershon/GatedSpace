import { ArrowUp, Cpu, ImagePlus, RefreshCw, Square } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { SiOllama } from "react-icons/si";
import { AttachmentStrip } from "renderer/components/SessionComposerControls/AttachmentStrip";
import { ComposerImage } from "renderer/components/SessionComposerControls/ComposerImage";
import { FlowMicrophone } from "renderer/components/SessionComposerControls/FlowMicrophone/FlowMicrophone";
import { GrowingTextarea } from "renderer/components/SessionComposerControls/GrowingTextarea";
import { createLinkedOutbox } from "renderer/components/SessionComposerControls/linked-delivery";
import { useComposerFileDrop } from "renderer/components/SessionComposerControls/useComposerFileDrop";
import { useLinkedDelivery } from "renderer/components/SessionComposerControls/useLinkedDelivery";
import { ConversationMessage } from "renderer/components/SessionConversation/ConversationMessage";
import { electronTrpc } from "renderer/lib/electron-trpc";
import { electronTrpcClient } from "renderer/lib/trpc-client";
import { prepareImage } from "renderer/routes/_authenticated/_dashboard/v2-workspace/$workspaceId/hooks/usePaneRegistry/components/ClaudeSessionPane/composer-images";
import type { OllamaPaneData } from "renderer/routes/_authenticated/_dashboard/v2-workspace/$workspaceId/types";
import { IMAGE_LIMIT_MESSAGE, MAX_CHAT_IMAGES } from "shared/image-attachments";
import { linkedPane } from "shared/linked-devices";
import type {
	OllamaDownload,
	OllamaImage,
	OllamaTranscript,
} from "shared/ollama";
import { applyOllamaEvent } from "shared/ollama";
import { ModelLibrary } from "./ModelLibrary";
import "../CodexSession/codex-session.css";
import "../SessionComposerControls/session-composer.css";
import "./ollama.css";

type DraftImage = OllamaImage & { draftId: string };
interface Draft {
	text: string;
	images: DraftImage[];
}
const drafts = new Map<string, Draft>();
const linkedOutbox = createLinkedOutbox<DraftImage>();
export function disposeOllamaPane(key: string) {
	drafts.delete(key);
	if (linkedPane(key)) return Promise.resolve();
	return electronTrpcClient.ollama.close.mutate({ key });
}
export function OllamaSession({
	paneId,
	data,
	onUpdate,
}: {
	paneId: string;
	data: OllamaPaneData;
	onUpdate: (patch: OllamaPaneData) => void;
}) {
	const [chat, setChat] = useState<OllamaTranscript>();
	const [downloads, setDownloads] = useState<OllamaDownload[]>([]);
	const [error, setError] = useState("");
	const [connectionError, setConnectionError] = useState("");
	const [submitting, setPending] = useState(false);
	const [preparing, setPreparing] = useState(false);
	const [draft, setDraft] = useState(() => drafts.get(paneId)?.text ?? "");
	const [images, setImages] = useState<DraftImage[]>(
		() => drafts.get(paneId)?.images ?? [],
	);
	const [shown, setShown] = useState(60);
	const input = useRef<HTMLTextAreaElement>(null);
	const picker = useRef<HTMLInputElement>(null);
	const preparingRef = useRef(false);
	const sendLock = useRef(false);
	const scroll = useRef<HTMLDivElement>(null);
	const pinned = useRef(true);
	const previousHeight = useRef<number | null>(null);
	const complete = useRef(new Set<string>());
	const api = electronTrpcClient.ollama;
	const linked = Boolean(linkedPane(paneId));
	const models = electronTrpc.ollama.models.useQuery(
		linked ? { key: paneId } : undefined,
		{
			retry: false,
			staleTime: 30_000,
		},
	);
	electronTrpc.ollama.stream.useSubscription(
		{ key: paneId },
		{
			onData: (event) => {
				setChat((prev) => applyOllamaEvent(prev, event));
				setConnectionError("");
			},
			onError: (e) => setConnectionError(e.message),
		},
	);
	electronTrpc.ollama.downloads.useSubscription(undefined, {
		enabled: !linked,
		onData: (next) => {
			setDownloads(next);
			const done = new Set(
				next.filter((d) => d.status === "complete").map((d) => d.model),
			);
			if ([...done].some((n) => !complete.current.has(n)))
				void models.refetch();
			complete.current = done;
		},
	});
	const available = models.data ?? [];
	const selectedName = data.model ?? available[0]?.name ?? "";
	const model = available.find((m) => m.name === selectedName);
	const online = Boolean(models.data && !models.isError);
	const working = chat?.status === "working";
	const items = chat?.messages ?? [];
	useEffect(() => {
		if (draft || images.length) drafts.set(paneId, { text: draft, images });
		else drafts.delete(paneId);
	}, [paneId, draft, images]);
	// biome-ignore lint/correctness/useExhaustiveDependencies: the DOM height changes when messages stream or an earlier page is revealed.
	useLayoutEffect(() => {
		const el = scroll.current;
		if (!el) return;
		if (previousHeight.current !== null) {
			el.scrollTop += el.scrollHeight - previousHeight.current;
			previousHeight.current = null;
		} else if (pinned.current) el.scrollTop = el.scrollHeight;
	}, [chat, shown]);
	async function attach(files: File[]) {
		if (!files.length || preparingRef.current) return;
		if (!model?.vision) {
			setError("Choose a vision model before attaching images.");
			return;
		}
		if (images.length + files.length > MAX_CHAT_IMAGES) {
			setError(IMAGE_LIMIT_MESSAGE);
			return;
		}
		preparingRef.current = true;
		setPreparing(true);
		setError("");
		try {
			const prepared = await Promise.all(
				files.map(async (file, index) => ({
					...(await prepareImage(file, index)),
					draftId: crypto.randomUUID(),
				})),
			);
			setImages((prev) => [...prev, ...prepared]);
		} catch (e) {
			setError((e as Error).message);
		} finally {
			preparingRef.current = false;
			setPreparing(false);
		}
	}
	const drop = useComposerFileDrop(attach);
	const delivery = useLinkedDelivery(linkedOutbox, {
		key: paneId,
		draft: { text: draft, images },
		write: (next) => {
			drafts.set(paneId, next);
			setDraft(next.text);
			setImages(next.images);
		},
		messageId: chat?.messages.findLast((item) => item.role === "user")?.id,
		onError: setError,
	});
	const pending = submitting || delivery.blocked;
	const canSend =
		online &&
		Boolean(
			model &&
				chat &&
				!working &&
				!preparing &&
				!pending &&
				(draft.trim() || images.length) &&
				(!images.length || model.vision),
		);
	async function send() {
		if (!canSend || !model || sendLock.current || preparingRef.current) return;
		sendLock.current = true;
		setPending(true);
		setError("");
		pinned.current = true;
		try {
			const dispatch = () =>
				api.send.mutate({
					key: paneId,
					model: model.name,
					text: draft,
					images,
				});
			if (delivery.submit) {
				if (!(await delivery.submit(dispatch))) return;
			} else await dispatch();
			onUpdate({
				model: model.name,
				...(!data.title
					? {
							title: (
								draft.trim().split(/\r?\n/)[0] ||
								images[0]?.name ||
								"Ollama"
							).slice(0, 72),
						}
					: {}),
			});
			if (delivery.submit) return;
			setDraft((v) => (v === draft ? "" : v));
			setImages((prev) => prev.filter((i) => !images.includes(i)));
		} catch (e) {
			setError((e as Error).message);
		} finally {
			sendLock.current = false;
			setPending(false);
		}
	}
	return (
		<section
			className="ollama-conversation ollama-dark-surface"
			aria-label="Ollama conversation"
		>
			<div
				className="codex-transcript-scroll"
				ref={scroll}
				onScroll={(e) => {
					const el = e.currentTarget;
					pinned.current =
						el.scrollHeight - el.scrollTop - el.clientHeight < 48;
				}}
			>
				<div
					className={`codex-transcript${items.length ? "" : " codex-transcript-empty"}`}
				>
					{!items.length && (
						<div className="ollama-welcome">
							<SiOllama size={36} aria-hidden="true" />
							<h2>Ollama</h2>
							<p>
								{models.isLoading
									? "Checking local models…"
									: !online
										? linked
											? "Open Ollama on the desktop to connect."
											: "Open Ollama on this computer to connect."
										: !available.length
											? linked
												? "Install a model on the desktop."
												: "Download your first local model below."
											: model?.vision
												? "Send a message or add an image."
												: linked
													? "Chat with a model running on the desktop."
													: "Chat with a model running on this computer."}
							</p>
						</div>
					)}
					{items.length > shown && (
						<button
							type="button"
							className="codex-earlier"
							onClick={() => {
								previousHeight.current = scroll.current?.scrollHeight ?? null;
								pinned.current = false;
								setShown((n) => n + 60);
							}}
						>
							Load earlier messages
						</button>
					)}
					{items
						.slice(-shown)
						.map((m) =>
							m.text || m.images?.length ? (
								<ConversationMessage
									key={m.id}
									id={m.id}
									text={m.text}
									user={m.role === "user"}
									at={m.at}
									attachments={
										m.images?.length ? (
											<div className="codex-message-images">
												{m.images.map((i) =>
													i.thumbnail ? (
														<ComposerImage
															key={i.id}
															name={i.name}
															source={i.thumbnail}
														/>
													) : (
														<span key={i.id}>{i.name}</span>
													),
												)}
											</div>
										) : undefined
									}
								/>
							) : null,
						)}
					{working && (
						<output className="ollama-working">
							<Cpu size={15} className="motion-safe:animate-pulse" />{" "}
							{linked ? "Generating on desktop…" : "Generating locally…"}
						</output>
					)}
					{chat?.status === "stopped" && (
						<p className="ollama-working">Response stopped</p>
					)}
				</div>
			</div>
			<div className="session-composer-area">
				{delivery.feedback}
				{models.isError && (
					<div className="ollama-connection">
						<output className="select-text cursor-text">
							{models.error.message}
						</output>
						<button type="button" onClick={() => void models.refetch()}>
							<RefreshCw size={13} />
							Retry
						</button>
						{!linked && (
							<a
								href="https://ollama.com/download"
								target="_blank"
								rel="noreferrer"
							>
								Get Ollama
							</a>
						)}
					</div>
				)}
				{(error || connectionError || chat?.error) && (
					<p className="ollama-error select-text cursor-text" role="alert">
						{error || connectionError || chat?.error}
					</p>
				)}
				{!model && data.model && online && (
					<p className="ollama-working">
						{data.model} is unavailable. Choose an installed model.
					</p>
				)}
				{model &&
					!model.vision &&
					(images.length > 0 || items.some((m) => m.images?.length)) && (
						<p className="ollama-working">
							{images.length
								? "Choose a vision model to send the attached images."
								: "This model reads the written conversation. Choose a vision model to include earlier images."}
						</p>
					)}
				<div
					className="session-composer"
					data-dragging={drop.dragging}
					{...drop.handlers}
				>
					{images.length > 0 && (
						<AttachmentStrip>
							{images.map((i) => (
								<ComposerImage
									key={i.draftId}
									name={i.name}
									source={i.thumbnail ?? `data:${i.mediaType};base64,${i.data}`}
									onRemove={() =>
										setImages((prev) => prev.filter((val) => val !== i))
									}
								/>
							))}
						</AttachmentStrip>
					)}
					<div className="session-input">
						<GrowingTextarea
							ref={input}
							value={draft}
							aria-label="Message Ollama"
							placeholder={
								linked
									? "Message the desktop model…"
									: "Message your local model…"
							}
							onChange={(e) => setDraft(e.target.value)}
							onPaste={(e) => {
								const files = Array.from(e.clipboardData.files);
								if (files.length) {
									e.preventDefault();
									void attach(files);
								}
							}}
							onKeyDown={(e) => {
								if (
									e.key === "Enter" &&
									!e.shiftKey &&
									!e.nativeEvent.isComposing
								) {
									e.preventDefault();
									void send();
								}
							}}
						/>
					</div>
					<div className="session-composer-toolbar">
						<button
							type="button"
							className="session-attach"
							disabled={!model?.vision || preparing}
							aria-label="Attach images"
							title={
								model?.vision
									? "Attach images"
									: "Images require a vision model"
							}
							onClick={() => picker.current?.click()}
						>
							<ImagePlus size={18} />
						</button>
						<input
							ref={picker}
							type="file"
							multiple
							accept="image/*"
							hidden
							onChange={(e) => {
								void attach(Array.from(e.target.files ?? []));
								e.target.value = "";
							}}
						/>
						<ModelLibrary
							linked={linked}
							models={available}
							selected={selectedName}
							disabled={Boolean(working || pending || preparing)}
							online={online}
							refreshing={models.isFetching}
							downloads={downloads}
							onRefresh={() => void models.refetch()}
							onSelect={(name) => {
								onUpdate({ model: name });
								setError("");
							}}
							onDownload={(model) => api.download.mutate({ model })}
							onCancel={(model) => api.cancelDownload.mutate({ model })}
						/>
						<span aria-hidden="true" />
						<FlowMicrophone
							paneId={paneId}
							textarea={input}
							onText={setDraft}
							onError={setError}
						/>
						<button
							type="button"
							className={working ? "session-send session-stop" : "session-send"}
							aria-label={working ? "Stop response" : "Send message"}
							disabled={!working && !canSend}
							onClick={() =>
								working
									? void api.stop
											.mutate({ key: paneId })
											.catch((e) => setError(e.message))
									: void send()
							}
						>
							{working ? (
								<Square size={14} fill="currentColor" />
							) : (
								<ArrowUp size={18} />
							)}
						</button>
					</div>
				</div>
			</div>
		</section>
	);
}
