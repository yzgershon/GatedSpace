import { ArrowUp, Plus, Square } from "lucide-react";
import { type RefObject, useEffect, useRef, useState } from "react";
import { AttachmentStrip } from "renderer/components/SessionComposerControls/AttachmentStrip";
import { ComposerImage } from "renderer/components/SessionComposerControls/ComposerImage";
import { FlowMicrophone } from "renderer/components/SessionComposerControls/FlowMicrophone/FlowMicrophone";
import { GrowingTextarea } from "renderer/components/SessionComposerControls/GrowingTextarea";
import { createLinkedOutbox } from "renderer/components/SessionComposerControls/linked-delivery";
import { SessionComposerButtons } from "renderer/components/SessionComposerControls/SessionComposerButtons/SessionComposerButtons";
import { useComposerFileDrop } from "renderer/components/SessionComposerControls/useComposerFileDrop";
import { useLinkedDelivery } from "renderer/components/SessionComposerControls/useLinkedDelivery";
import { electronTrpcClient } from "renderer/lib/trpc-client";
import { prepareImage } from "renderer/routes/_authenticated/_dashboard/v2-workspace/$workspaceId/hooks/usePaneRegistry/components/ClaudeSessionPane/composer-images";
import type { GeminiImage, GeminiSessionSnapshot } from "shared/gemini-session";
import { IMAGE_LIMIT_MESSAGE, MAX_CHAT_IMAGES } from "shared/image-attachments";
import { geminiDrafts } from "../../pane-state";

const linkedOutbox = createLinkedOutbox<GeminiImage>();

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
	const model = session.controls?.find(
		(control) => (control.kind ?? control.id) === "model",
	);
	const effort = session.controls?.find(
		(control) =>
			control.kind === "effort" ||
			(!control.kind &&
				["thought_level", "thinking_level"].includes(control.id)),
	);
	const picker = useRef<HTMLInputElement>(null);
	const [submitting, setPending] = useState(false);
	const delivery = useLinkedDelivery(linkedOutbox, {
		key: paneId,
		draft: { text: draft, images },
		write: (next) => {
			geminiDrafts.set(paneId, next);
			setDraft(next.text);
			setImages(next.images);
		},
		messageId: session.items.findLast((item) => item.kind === "user")?.id,
		onError,
	});
	const pending = submitting || delivery.blocked;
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
			const dispatch = () =>
				electronTrpcClient.geminiSession.send.mutate({
					key: paneId,
					text: draft.trim(),
					images,
				});
			if (delivery.submit) {
				onSend();
				await delivery.submit(dispatch);
				return;
			}
			await dispatch();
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
			{delivery.feedback}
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
								<Plus size={23} />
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
					{model || effort ? (
						<SessionComposerButtons
							provider="Gemini"
							model={model?.currentValue ?? ""}
							models={
								model?.options.map(({ value, name }) => ({
									id: value,
									name,
								})) ?? []
							}
							onModelChange={
								model ? (value) => void change(model.id, value) : undefined
							}
							effort={effort?.currentValue ?? ""}
							efforts={effort?.options.map((choice) => choice.value) ?? []}
							effortNames={Object.fromEntries(
								effort?.options.map(({ value, name }) => [value, name]) ?? [],
							)}
							onEffortChange={(value) => {
								if (effort) void change(effort.id, value);
							}}
							showEffortReset={false}
							deferEffortChange
							disabled={!ready || changing || pending}
						/>
					) : (
						<span aria-hidden="true" />
					)}
					<FlowMicrophone
						paneId={paneId}
						textarea={input}
						onText={setDraft}
						onError={onError}
					/>
					<button
						type="button"
						className={working ? "session-send session-stop" : "session-send"}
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
