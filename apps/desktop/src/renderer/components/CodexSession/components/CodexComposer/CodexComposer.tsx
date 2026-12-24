import { useQuery } from "@tanstack/react-query";
import { ArrowUp, Check, ListPlus, Plus, Square, X } from "lucide-react";
import {
	type SetStateAction,
	useEffect,
	useMemo,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import { AttachmentStrip } from "renderer/components/SessionComposerControls/AttachmentStrip";
import { ComposerImage } from "renderer/components/SessionComposerControls/ComposerImage";
import { FlowMicrophone } from "renderer/components/SessionComposerControls/FlowMicrophone/FlowMicrophone";
import { GrowingTextarea } from "renderer/components/SessionComposerControls/GrowingTextarea";
import { createLinkedOutbox } from "renderer/components/SessionComposerControls/linked-delivery";
import { MessageQueue } from "renderer/components/SessionComposerControls/MessageQueue/MessageQueue";
import { useMessageQueue } from "renderer/components/SessionComposerControls/MessageQueue/useMessageQueue";
import { useQueuedMessageEdit } from "renderer/components/SessionComposerControls/MessageQueue/useQueuedMessageEdit";
import { sessionModelOptions } from "renderer/components/SessionComposerControls/model-labels";
import { SessionChangesPill } from "renderer/components/SessionComposerControls/SessionChangesPill";
import { SessionComposerButtons as SessionComposerSettings } from "renderer/components/SessionComposerControls/SessionComposerButtons/SessionComposerButtons";
import { useComposerFileDrop } from "renderer/components/SessionComposerControls/useComposerFileDrop";
import { useLinkedDelivery } from "renderer/components/SessionComposerControls/useLinkedDelivery";
import {
	appendFileReference,
	resolveChatFile,
} from "renderer/lib/chat-file-attachments";
import {
	type CodexDraft,
	getCodexDraft,
	subscribeCodexDraft,
	updateCodexDraft,
} from "renderer/lib/codex-session/draft";
import { useLinkedMode } from "renderer/lib/linked-devices/useLinkedMode";
import { readChatImage } from "renderer/lib/prepare-chat-image";
import { electronTrpcClient } from "renderer/lib/trpc-client";
import { requestAccountSwap } from "renderer/stores/claude-account-swap";
import { codexTaskChanges } from "shared/codex-session/changes";
import { resolveCodexEffort } from "shared/codex-session/controls";
import { defaultCodexPermission } from "shared/codex-session/permissions";
import {
	type CodexModel,
	type CodexPermission,
	type CodexSessionState,
	isCodexUserQuestion,
} from "shared/codex-session/types";
import { IMAGE_LIMIT_MESSAGE, MAX_CHAT_IMAGES } from "shared/image-attachments";
import { linkedPane } from "shared/linked-devices";
import { ComputerControl } from "../ComputerControl/ComputerControl";
import { CODEX_COMMANDS, parseCodexCommand } from "./commands";

const linkedOutbox = createLinkedOutbox<CodexDraft["images"][number]>();

export function CodexComposer({
	paneId,
	state,
	models,
	modelsLoading = false,
	modelsError,
	onRefreshModels,
	onError,
}: {
	paneId: string;
	state?: CodexSessionState;
	models: CodexModel[];
	modelsLoading?: boolean;
	modelsError?: string;
	onRefreshModels?: () => void;
	onError: (error: string | null) => void;
}) {
	const saved = useSyncExternalStore(
		(fn) => subscribeCodexDraft(paneId, fn),
		() => getCodexDraft(paneId),
	);
	const draft = saved.text;
	const images = saved.images;
	const setDraft = (next: SetStateAction<string>) =>
		updateCodexDraft(paneId, {
			text:
				typeof next === "function" ? next(getCodexDraft(paneId).text) : next,
		});
	const setImages = (next: SetStateAction<typeof images>) =>
		updateCodexDraft(paneId, {
			images:
				typeof next === "function" ? next(getCodexDraft(paneId).images) : next,
		});
	const chosenModel = saved.model ?? "";
	const setChosenModel = (value: string) =>
		updateCodexDraft(
			paneId,
			{ model: value },
			{ transient: Boolean(editor.id) },
		);
	const chosenEffort = saved.effort ?? "";
	const setChosenEffort = (value: string) =>
		updateCodexDraft(
			paneId,
			{ effort: value },
			{ transient: Boolean(editor.id) },
		);
	const linked = linkedPane(paneId);
	const remoteMode = useLinkedMode(paneId, "codex");
	const permission = linked
		? (state?.permission ?? "default")
		: (saved.permission ?? defaultCodexPermission());
	const setPermission = (value: CodexPermission) =>
		updateCodexDraft(paneId, { permission: value });
	const plan = linked ? !!state?.plan : (saved.plan ?? false);
	const setPlan = (value: boolean) => updateCodexDraft(paneId, { plan: value });
	const fast = saved.fast ?? false;
	const setFast = (value: boolean) =>
		updateCodexDraft(
			paneId,
			{ fast: value },
			{ transient: Boolean(editor.id) },
		);
	const [submitting, setSending] = useState(false);
	const [preparing, setPreparing] = useState(0);
	const pendingAttachments = useRef(0);
	const [notice, setNotice] = useState("");
	const [caret, setCaret] = useState(0);
	const [menuIndex, setMenuIndex] = useState(0);
	const [menuDismissed, setMenuDismissed] = useState(false);
	const skillQuery = useQuery({
		queryKey: ["native-codex-skills", linked?.machineId, state?.cwd],
		queryFn: () =>
			electronTrpcClient.codexSession.skills.query({
				key: paneId,
				cwd: state?.cwd ?? "",
			}),
		enabled: Boolean(state?.cwd),
		staleTime: 60_000,
		retry: false,
	});
	const textarea = useRef<HTMLTextAreaElement>(null);
	const fileInput = useRef<HTMLInputElement>(null);
	const model = chosenModel || state?.model || models[0]?.id || "";
	const selected = models.find((m) => m.id === model);
	const effort = resolveCodexEffort(selected, chosenEffort || state?.effort);
	const working = state?.status === "working";
	const answeringQuestion = state?.approvals.some(isCodexUserQuestion) ?? false;
	const queue = useMessageQueue(paneId);
	const delivery = useLinkedDelivery(linkedOutbox, {
		key: paneId,
		draft: { text: draft, images },
		write: (value) => updateCodexDraft(paneId, value),
		messageId: linked
			? state?.items.findLast((item) => item.kind === "user")?.id
			: undefined,
		queueId: queue.state.entries.at(-1)?.id,
		onError,
	});
	const sending = submitting || delivery.blocked;
	const editor = useQueuedMessageEdit({
		key: paneId,
		queue,
		read: () => {
			const current = getCodexDraft(paneId);
			return {
				provider: "codex",
				text: current.text,
				images: current.images.map((i) => i.url),
				model: current.model || model,
				effort: current.effort || effort,
				permission: current.permission ?? permission,
				plan: current.plan ?? plan,
				fast: current.fast ?? fast,
			};
		},
		write: (prompt) => {
			if (prompt.provider !== "codex") return;
			updateCodexDraft(
				paneId,
				{
					...prompt,
					images: (prompt.images ?? []).map((url, i) => ({
						name: `Image ${i + 1}`,
						url,
					})),
				},
				{ transient: true },
			);
			setCaret(prompt.text.length);
			setMenuDismissed(true);
		},
		focus: () => textarea.current?.focus(),
	});
	const changes = useMemo(() => codexTaskChanges(state), [state]);
	const before = draft.slice(0, caret);
	const skillToken = before.match(/(?:^|\s)\$([\w.:-]*)$/);
	const slashToken = before.match(/^\/(\S*)$/);
	const command = parseCodexCommand(before);
	const options = menuDismissed
		? []
		: skillToken
			? (skillQuery.data ?? [])
					.filter((s) =>
						s.name.toLowerCase().includes(skillToken[1].toLowerCase()),
					)
					.map((s) => ({
						name: `$${s.name}`,
						description: s.description,
						insert: `$${s.name} `,
					}))
			: slashToken
				? CODEX_COMMANDS.filter((c) => c.name.includes(before))
				: command?.name === "model" && before.includes(" ")
					? sessionModelOptions(models)
							.filter((m) =>
								`${m.id} ${m.name} ${m.label}`
									.toLowerCase()
									.includes(command.args.toLowerCase()),
							)
							.map((m) => ({
								name: m.label,
								description: m.id,
								insert: `/model ${m.id}`,
							}))
					: command?.name === "effort" && before.includes(" ")
						? (selected?.efforts ?? [])
								.filter((e) => e.startsWith(command.args))
								.map((e) => ({
									name: e === "xhigh" ? "Extra High" : e,
									description: "Reasoning effort",
									insert: `/effort ${e}`,
								}))
						: command?.name === "permissions" && before.includes(" ")
							? ["default", "read-only", "full-access"]
									.filter((value) => value.startsWith(command.args))
									.map((value) => ({
										name: value,
										description: "Codex permissions",
										insert: `/permissions ${value}`,
									}))
							: [];
	const visibleOptions = options.slice(0, 8);
	const choose = (item: { insert: string }) => {
		const start = skillToken ? caret - skillToken[1].length - 1 : 0;
		const next = draft.slice(0, start) + item.insert + draft.slice(caret);
		setDraft(next);
		setCaret(start + item.insert.length);
		setMenuIndex(0);
		setMenuDismissed(!item.insert.endsWith(" "));
		requestAnimationFrame(() => {
			textarea.current?.focus();
			textarea.current?.setSelectionRange(
				start + item.insert.length,
				start + item.insert.length,
			);
		});
	};
	const runCommand = async (name: string, args: string) => {
		if (!args && ["model", "effort", "permissions"].includes(name)) {
			const next = `/${name} `;
			setDraft(next);
			setCaret(next.length);
			setMenuDismissed(false);
			return false;
		}
		if (linked && name === "swap")
			throw new Error(
				"Change accounts on the desktop running this conversation.",
			);
		if (name === "swap") {
			requestAccountSwap({
				kind: "codex",
				paneKey: paneId,
				paneTitle: state?.title,
			});
		} else if (name === "model") {
			const next = models.find(
				(m) => m.id === args || m.name.toLowerCase() === args.toLowerCase(),
			);
			if (!next)
				throw new Error(
					`Use /model followed by a model ID, or choose one from the model menu.`,
				);
			setChosenModel(next.id);
			setChosenEffort(resolveCodexEffort(next, effort));
			setNotice(`Model set to ${next.name || next.id}.`);
		} else if (name === "effort") {
			const next = /^(extra[- ]?high)$/i.test(args)
				? "xhigh"
				: args.toLowerCase();
			if (!selected?.efforts.includes(next))
				throw new Error(
					`Available efforts: ${(selected?.efforts ?? []).join(", ")}.`,
				);
			setChosenEffort(next);
			setNotice(`Effort set to ${next === "xhigh" ? "Extra High" : next}.`);
		} else if (name === "permissions") {
			if (!["default", "read-only", "full-access"].includes(args))
				throw new Error("Use /permissions default, read-only, or full-access.");
			if (remoteMode) return remoteMode.change(args);
			setPermission(args as CodexPermission);
			setPlan(false);
			setNotice(`Permissions set to ${args}.`);
		} else if (name === "review" || name === "compact") {
			await electronTrpcClient.codexSession.command.mutate({
				key: paneId,
				command: name,
				args,
			});
			setNotice("");
		} else if (name === "skills") {
			setDraft("$");
			setCaret(1);
			setMenuDismissed(false);
			if (skillQuery.isError) void skillQuery.refetch();
			return false;
		} else if (name === "status")
			setNotice(
				`${selected?.name || model} · ${effort === "xhigh" ? "Extra High" : effort} · ${permission} permissions`,
			);
		else if (name === "help")
			setNotice(CODEX_COMMANDS.map((c) => c.name).join(" · "));
		else
			throw new Error(
				`Unknown command /${name}. Type / to see available commands.`,
			);
		return true;
	};
	useEffect(() => {
		const listener = (event: Event) => {
			updateCodexDraft(paneId, { text: (event as CustomEvent<string>).detail });
			textarea.current?.focus();
		};
		window.addEventListener(`codex-draft:${paneId}`, listener);
		return () => window.removeEventListener(`codex-draft:${paneId}`, listener);
	}, [paneId]);
	const attach = async (files: File[]) => {
		if (!files.length) return;
		pendingAttachments.current++;
		setPreparing(pendingAttachments.current);
		onError(null);
		try {
			for (const file of files) {
				try {
					const result = await resolveChatFile(
						file,
						linked ? "linked" : undefined,
					);
					if (result.kind === "image") {
						if (getCodexDraft(paneId).images.length >= MAX_CHAT_IMAGES) {
							onError(IMAGE_LIMIT_MESSAGE);
							continue;
						}
						const url = await readChatImage(file, result.mime);
						if (getCodexDraft(paneId).images.length >= MAX_CHAT_IMAGES) {
							onError(IMAGE_LIMIT_MESSAGE);
							continue;
						}
						setImages((prev) => [...prev, { name: file.name, url }]);
					} else setDraft((prev) => appendFileReference(prev, result.text));
				} catch (error) {
					onError(
						error instanceof Error
							? error.message
							: `Could not read ${file.name}. Try attaching it again.`,
					);
				}
			}
		} finally {
			pendingAttachments.current--;
			setPreparing(pendingAttachments.current);
		}
	};
	const fileDrop = useComposerFileDrop(attach);
	const send = async () => {
		if (
			pendingAttachments.current > 0 ||
			remoteMode?.pending ||
			sending ||
			editor.busy ||
			(!editor.id && !working && state?.status !== "idle") ||
			(!draft.trim() && !images.length)
		)
			return;
		setSending(true);
		onError(null);
		try {
			if (editor.id) {
				await editor.save({
					provider: "codex",
					text: draft,
					images: images.map((i) => i.url),
					model,
					effort,
					permission,
					plan,
					fast,
				});
				return;
			}
			const command = parseCodexCommand(draft);
			if (command) {
				if (working || queue.state.entries.length)
					throw new Error(
						"Wait for the queue and current turn to finish before running a slash command.",
					);
				const clear = await runCommand(command.name, command.args);
				if (clear && getCodexDraft(paneId).text === draft) setDraft("");
				return;
			}
			setNotice("");
			const prompt = {
				provider: "codex" as const,
				text: draft.trim(),
				model,
				effort,
				permission,
				plan,
				fast,
				images: images.map((i) => i.url),
			};
			// Save resolved defaults too, so a later provider default cannot change
			// the choices this conversation actually used.
			updateCodexDraft(paneId, { model, effort, fast });
			const queued =
				!answeringQuestion && (working || queue.state.entries.length > 0);
			const dispatch = () =>
				queued
					? queue.enqueue(prompt)
					: electronTrpcClient.codexSession.send.mutate({
							key: paneId,
							...prompt,
						});
			if (delivery.submit) {
				await delivery.submit(dispatch, queued);
				return;
			}
			await dispatch();
			// Do not erase a follow-up the user typed while Codex accepted the turn.
			const current = getCodexDraft(paneId);
			updateCodexDraft(paneId, {
				...(current.text === draft ? { text: "" } : {}),
				images: current.images.filter((image) => !images.includes(image)),
			});
		} catch (e) {
			onError(e instanceof Error ? e.message : String(e));
		} finally {
			setSending(false);
		}
	};
	return (
		<div className="session-composer-area">
			{delivery.feedback}
			<SessionChangesPill changes={changes} provider="codex" />
			{notice && (
				<output className="codex-command-notice">
					{notice}
					<button
						type="button"
						aria-label="Dismiss command result"
						onClick={() => setNotice("")}
					>
						<X size={12} />
					</button>
				</output>
			)}
			{!menuDismissed && (visibleOptions.length > 0 || skillToken) && (
				<div
					className="codex-command-menu"
					id={`codex-commands-${paneId}`}
					role="listbox"
					aria-label="Commands and skills"
				>
					{visibleOptions.map((option, index) => (
						<button
							type="button"
							role="option"
							aria-selected={index === menuIndex}
							id={`codex-command-${paneId}-${index}`}
							key={option.name}
							onMouseDown={(event) => event.preventDefault()}
							onClick={() => choose(option)}
						>
							<strong>{option.name}</strong>
							<span>{option.description}</span>
						</button>
					))}
					{!visibleOptions.length && (
						<p>
							{skillQuery.isPending
								? "Loading skills…"
								: skillQuery.isError
									? "Could not load skills. Run /skills to retry."
									: "No matching skills in this workspace."}
						</p>
					)}
				</div>
			)}
			<MessageQueue queue={queue} provider="codex" editor={editor} />
			<div
				className="session-composer"
				{...fileDrop.handlers}
				data-dragging={fileDrop.dragging}
				aria-busy={preparing > 0}
			>
				{(fileDrop.dragging || preparing > 0) && (
					<output className="session-attachment-status">
						{preparing > 0
							? "Preparing attachments..."
							: "Drop files to attach"}
					</output>
				)}
				{images.length > 0 && (
					<AttachmentStrip>
						{images.map((image, index) => (
							<ComposerImage
								key={`${image.name}:${index}`}
								name={image.name}
								source={image.url}
								onRemove={() =>
									setImages((prev) => prev.filter((_, i) => i !== index))
								}
							/>
						))}
					</AttachmentStrip>
				)}
				<div className="session-input">
					<GrowingTextarea
						ref={textarea}
						aria-label="Message Codex"
						placeholder="Ask to make changes, /commands, or $skills…"
						value={draft}
						rows={2}
						onChange={(e) => {
							setDraft(e.target.value);
							setCaret(e.target.selectionStart);
							setMenuIndex(0);
							setMenuDismissed(false);
						}}
						onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
						aria-controls={
							visibleOptions.length ? `codex-commands-${paneId}` : undefined
						}
						aria-activedescendant={
							visibleOptions.length
								? `codex-command-${paneId}-${Math.min(menuIndex, visibleOptions.length - 1)}`
								: undefined
						}
						onPaste={(e) => {
							const files = Array.from(e.clipboardData.files);
							if (files.length) {
								e.preventDefault();
								void attach(files).catch((err: Error) => onError(err.message));
							}
						}}
						onKeyDown={(e) => {
							if (e.nativeEvent.isComposing) return;
							const highlighted =
								visibleOptions[Math.min(menuIndex, visibleOptions.length - 1)];
							if (
								highlighted &&
								e.key === "Enter" &&
								!e.shiftKey &&
								(skillToken ||
									(slashToken &&
										!CODEX_COMMANDS.some((c) => c.name === before)))
							) {
								e.preventDefault();
								choose(highlighted);
								return;
							}
							if (
								visibleOptions.length &&
								["ArrowUp", "ArrowDown", "Tab", "Escape"].includes(e.key)
							) {
								e.preventDefault();
								if (e.key === "Escape") setMenuDismissed(true);
								else if (e.key === "Tab" && highlighted) choose(highlighted);
								else
									setMenuIndex(
										(i) =>
											(i +
												(e.key === "ArrowDown" ? 1 : -1) +
												visibleOptions.length) %
											visibleOptions.length,
									);
								return;
							}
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
					<input
						ref={fileInput}
						type="file"
						multiple
						hidden
						onChange={(e) => {
							void attach(Array.from(e.target.files ?? [])).catch(
								(err: Error) => onError(err.message),
							);
							e.target.value = "";
						}}
					/>
					<button
						type="button"
						className="session-attach"
						aria-label="Attach files"
						title="Attach files"
						onClick={() => fileInput.current?.click()}
					>
						<Plus size={23} />
					</button>
					{!linked && <ComputerControl paneId={paneId} />}
					<SessionComposerSettings
						provider="Codex"
						model={model}
						models={models}
						onModelMenuOpenChange={(open) => {
							if (open) onRefreshModels?.();
						}}
						onModelChange={(id) => {
							setChosenModel(id);
							setChosenEffort(
								resolveCodexEffort(
									models.find((m) => m.id === id),
									effort,
								),
							);
						}}
						mode={remoteMode?.mode ?? (plan ? "plan" : permission)}
						modeHint={remoteMode?.hint}
						modes={[
							{
								id: "default",
								label: "Auto",
								description: "Work with approval when needed",
							},
							{
								id: "plan",
								label: "Plan",
								description: "Think through the approach first",
								kind: "plan",
							},
							{
								id: "full-access",
								label: "Full access",
								description: "Work without approval prompts",
								kind: "full",
							},
							...(remoteMode || permission === "read-only"
								? [
										{
											id: "read-only",
											label: "Read only",
											description: "Explore without editing files",
										},
									]
								: []),
						]}
						onModeChange={
							remoteMode
								? remoteMode.disabled
									? undefined
									: (value) => void remoteMode.change(value)
								: (value) => {
										setPlan(value === "plan");
										setPermission(
											value === "plan" ? "default" : (value as CodexPermission),
										);
									}
						}
						effort={effort}
						efforts={selected?.efforts ?? []}
						effortUnavailableReason={
							selected?.efforts.length
								? undefined
								: modelsLoading
									? "Checking available models…"
									: modelsError
										? `Could not load models: ${modelsError}. Reopen this menu to retry.`
										: !selected
											? "This model is not listed by your Codex CLI. Choose an available model, or update Codex and reopen GatedSpace to load newer models."
											: "This model does not advertise adjustable reasoning effort."
						}
						onEffortChange={setChosenEffort}
						fast={fast}
						onFastChange={setFast}
						disabled={working || remoteMode?.pending}
					/>
					<FlowMicrophone
						paneId={paneId}
						textarea={textarea}
						onText={setDraft}
						onError={onError}
					/>
					{working && (draft.trim() || images.length > 0) && (
						<button
							type="button"
							className="session-send"
							aria-label={
								editor.id
									? "Save queued message"
									: answeringQuestion
										? "Send message"
										: "Queue message"
							}
							title={
								editor.id
									? "Save queued message"
									: answeringQuestion
										? "Send a message instead of answering the question"
										: "Send after the current turn"
							}
							disabled={preparing > 0 || sending || editor.busy}
							onClick={() => void send()}
						>
							{editor.id ? (
								<Check size={17} />
							) : answeringQuestion ? (
								<ArrowUp size={17} />
							) : (
								<ListPlus size={17} />
							)}
						</button>
					)}
					<button
						type="button"
						className={
							working && !editor.id
								? "session-send session-stop"
								: "session-send"
						}
						aria-label={
							working
								? "Stop Codex"
								: editor.id
									? "Save queued message"
									: "Send message"
						}
						disabled={
							!working &&
							(preparing > 0 ||
								remoteMode?.pending ||
								sending ||
								editor.busy ||
								(!editor.id && state?.status !== "idle") ||
								(!draft.trim() && !images.length))
						}
						onClick={() => {
							if (working)
								void electronTrpcClient.codexSession.interrupt
									.mutate({ key: paneId })
									.catch((e: Error) => onError(e.message));
							else void send();
						}}
					>
						{working ? (
							<Square size={15} fill="currentColor" />
						) : editor.id ? (
							<Check size={17} />
						) : (
							<ArrowUp size={17} />
						)}
					</button>
				</div>
			</div>
		</div>
	);
}
