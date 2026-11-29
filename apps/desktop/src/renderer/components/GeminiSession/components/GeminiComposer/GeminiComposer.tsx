import { ArrowUp, Plus, Square } from "lucide-react";
import { type RefObject, useEffect, useRef, useState } from "react";
import { usePresetIcon } from "renderer/assets/app-icons/preset-icons";
import { AttachmentStrip } from "renderer/components/SessionComposerControls/AttachmentStrip";
import { ComposerImage } from "renderer/components/SessionComposerControls/ComposerImage";
import { FlowMicrophone } from "renderer/components/SessionComposerControls/FlowMicrophone/FlowMicrophone";
import { GrowingTextarea } from "renderer/components/SessionComposerControls/GrowingTextarea";
import { useComposerFileDrop } from "renderer/components/SessionComposerControls/useComposerFileDrop";
import { electronTrpcClient } from "renderer/lib/trpc-client";
import { prepareImage } from "renderer/routes/_authenticated/_dashboard/v2-workspace/$workspaceId/hooks/usePaneRegistry/components/ClaudeSessionPane/composer-images";
import type { GeminiImage, GeminiSessionSnapshot } from "shared/gemini-session";
import { IMAGE_LIMIT_MESSAGE, MAX_CHAT_IMAGES } from "shared/image-attachments";
import { geminiDrafts } from "../../pane-state";

export function GeminiComposer({
	paneId,
	session,
	input,
	draft,
	setDraft,
	onError,
	onSend,
}: {
	paneId: string;
	session: GeminiSessionSnapshot;
	input: RefObject<HTMLTextAreaElement | null>;
	draft: string;
	setDraft: React.Dispatch<React.SetStateAction<string>>;
	onError: (text: string) => void;
	onSend: () => void;
}) {
	const [images, setImages] = useState<GeminiImage[]>(
		() => geminiDrafts.get(paneId)?.images ?? [],
	);
	const modelIcon = usePresetIcon("gemini");
	const picker = useRef<HTMLInputElement>(null);
	const [pending, setPending] = useState(false);
	const [preparing, setPreparing] = useState(false);
	const preparingRef = useRef(false);
	const [changing, setChanging] = useState(false);
	const working =
		session.status === "working" || session.status === "attention";
	const ready = session.status === "idle";
	useEffect(() => {
		if (draft || images.length)
			geminiDrafts.set(paneId, { text: draft, images });
		else geminiDrafts.delete(paneId);
	}, [paneId, draft, images]);
	async function attach(files: File[]) {
		if (!session.supportsImages || preparingRef.current || !files.length)
			return;
		if (images.length + files.length > MAX_CHAT_IMAGES) {
			onError(IMAGE_LIMIT_MESSAGE);
			return;
		}
		preparingRef.current = true;
		setPreparing(true);
		try {
			const added = await Promise.all(files.map(prepareImage));
			setImages((prev) => [...prev, ...added]);
		} catch (error) {
			onError(
				error instanceof Error ? error.message : "Could not attach this image.",
			);
		} finally {
			preparingRef.current = false;
			setPreparing(false);
		}
	}
	const drop = useComposerFileDrop(attach);
	async function send() {
		if (
			!ready ||
			pending ||
			preparingRef.current ||
			changing ||
			(!draft.trim() && !images.length)
		)
			return;
		setPending(true);
		onError("");
		try {
			await electronTrpcClient.geminiSession.send.mutate({
				key: paneId,
				text: draft.trim(),
				images,
			});
			setDraft((current) => (current === draft ? "" : current));
			setImages((current) =>
				current.filter((image) => !images.includes(image)),
			);
			onSend();
		} catch (error) {
			onError((error as Error).message);
		} finally {
			setPending(false);
		}
	}
	async function change(id: string, value: string) {
		setChanging(true);
		onError("");
		try {
			await electronTrpcClient.geminiSession.setOption.mutate({
				key: paneId,
				configId: id,
				value,
			});
		} catch (error) {
			onError((error as Error).message);
		} finally {
			setChanging(false);
		}
	}
	return (
		<div className="session-composer-area">
			<div
				className="session-composer"
				data-dragging={drop.dragging}
				{...drop.handlers}
			>
				{images.length > 0 && (
					<AttachmentStrip>
						{images.map((image, index) => (
							<ComposerImage
								key={`${image.name}-${index}`}
								name={image.name}
								source={
									image.thumbnail ??
									`data:${image.mediaType};base64,${image.data}`
								}
								onRemove={() =>
									setImages((prev) => prev.filter((entry) => entry !== image))
								}
							/>
						))}
					</AttachmentStrip>
				)}
				<div className="session-input">
					<GrowingTextarea
						ref={input}
						value={draft}
						onChange={(e) => setDraft(e.target.value)}
						aria-label="Message Gemini"
						placeholder="Ask Gemini to make changes…"
						onPaste={(e) => {
							const files = Array.from(e.clipboardData.files);
							if (session.supportsImages && files.length) {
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
					{session.supportsImages && (
						<>
							<button
								type="button"
								className="session-attach"
								aria-label="Attach images"
								title="Attach images"
								disabled={preparing}
								onClick={() => picker.current?.click()}
							>
								<Plus size={16} />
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
						</>
					)}
					{session.controls?.map((option) => (
						<div
							className="gemini-control"
							data-model={option.id === "model"}
							key={option.id}
						>
							{option.id === "model" && modelIcon && (
								<img src={modelIcon} alt="" />
							)}
							<select
								className="gemini-option"
								aria-label={option.name}
								title={option.name}
								value={option.currentValue}
								disabled={!ready || changing || pending}
								onChange={(e) => void change(option.id, e.target.value)}
							>
								{option.options.map((choice) => (
									<option key={choice.value} value={choice.value}>
										{choice.name}
									</option>
								))}
							</select>
						</div>
					))}
					<span aria-hidden="true" />
					<FlowMicrophone
						paneId={paneId}
						textarea={input}
						onText={setDraft}
						onError={onError}
					/>
					<button
						type="button"
						className="session-send"
						aria-label={working ? "Stop Gemini" : "Send message"}
						title={working ? "Stop" : "Send"}
						disabled={
							!working &&
							(!ready ||
								pending ||
								preparing ||
								changing ||
								(!draft.trim() && !images.length))
						}
						onClick={() =>
							working
								? void electronTrpcClient.geminiSession.interrupt
										.mutate({ key: paneId })
										.catch((e) => onError(e.message))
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
	);
}
