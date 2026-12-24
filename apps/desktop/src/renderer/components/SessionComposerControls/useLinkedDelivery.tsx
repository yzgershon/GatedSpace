import { AlertCircle, Check, LoaderCircle } from "lucide-react";
import { useLayoutEffect } from "react";
import { MAX_CHAT_IMAGES } from "shared/image-attachments";
import { linkedPane } from "shared/linked-devices";
import { useStore } from "zustand";
import type { LinkedOutbox, Submission } from "./linked-delivery";

export function useLinkedDelivery<Image>(
	outbox: LinkedOutbox<Image>,
	{
		key,
		draft,
		write,
		onError,
		messageId,
		queueId,
	}: {
		key?: string;
		draft: Submission<Image>;
		write: (next: Submission<Image>) => void;
		onError: (message: string) => void;
		messageId?: string;
		queueId?: string;
	},
) {
	const pane = linkedPane(key) ? key : undefined;
	const entry = useStore(outbox.store, (state) =>
		pane ? state[pane] : undefined,
	);
	const echoed =
		!!entry &&
		((!!messageId && messageId !== entry.messageId) ||
			(entry.queued && !!queueId && queueId !== entry.queueId));
	const failed = entry?.status === "failed";
	const accepted = entry?.status === "accepted";
	const empty = !draft.text && !draft.images.length;

	useLayoutEffect(() => {
		if (!pane || !entry) return;
		if (accepted && echoed) outbox.remove(pane, entry);
		// A late failure must never overwrite the next draft. Leave it available
		// for explicit recovery until the user has made space for it.
		if (failed && empty) {
			outbox.remove(pane, entry);
			write(entry.draft);
			onError(entry.error || "Check the desktop before sending again.");
		}
	}, [pane, outbox, entry, failed, empty, write, onError, accepted, echoed]);

	const submit = pane
		? (dispatch: () => unknown, queued = false) =>
				outbox.submit(
					pane,
					{ draft, queued, messageId, queueId },
					() => write({ text: "", images: [] }),
					dispatch,
				)
		: undefined;
	const Icon = failed ? AlertCircle : accepted ? Check : LoaderCircle;
	const label = failed
		? "Delivery unconfirmed"
		: accepted
			? entry?.queued
				? "Queued on desktop"
				: "Sent to desktop"
			: entry?.queued
				? "Queuing on desktop…"
				: "Sending to desktop…";

	return {
		submit,
		blocked: !!entry && !accepted,
		feedback:
			pane && entry && (failed || !echoed) ? (
				<div className="session-delivery" role={failed ? "alert" : "status"}>
					<span className="session-delivery-label">
						<Icon
							size={13}
							className={
								failed || accepted ? undefined : "motion-safe:animate-spin"
							}
							aria-hidden
						/>
						{label}
						{entry.draft.images.length > 0 && (
							<span>· {entry.draft.images.length} attached</span>
						)}
					</span>
					{entry.draft.text && (
						<span className="session-delivery-text">{entry.draft.text}</span>
					)}
					{failed && (
						<div>
							{entry.error}{" "}
							{entry.draft.images.length + draft.images.length <=
							MAX_CHAT_IMAGES ? (
								<button
									type="button"
									onClick={() => {
										write({
											text: [entry.draft.text, draft.text]
												.filter(Boolean)
												.join("\n\n"),
											images: [...entry.draft.images, ...draft.images],
										});
										outbox.remove(pane, entry);
									}}
								>
									Add to draft
								</button>
							) : (
								"Remove attachments to make room."
							)}{" "}
							<button type="button" onClick={() => outbox.remove(pane, entry)}>
								Discard unsent copy
							</button>
						</div>
					)}
				</div>
			) : null,
	};
}
