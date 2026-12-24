import { createStore } from "zustand/vanilla";

export interface Submission<Image> {
	text: string;
	images: Image[];
}

interface Delivery<Image> {
	draft: Submission<Image>;
	queued: boolean;
	messageId?: string;
	queueId?: string;
	status: "pending" | "accepted" | "failed";
	error?: string;
}

// One outbox per provider. A pane may unmount during a round trip. Keep the
// original payload until acknowledgment, separate from the editable follow-up.
// Nothing in this store is ever sent automatically or added to history.
export function createLinkedOutbox<Image>() {
	const store = createStore<Record<string, Delivery<Image>>>(() => ({}));
	function replace(
		key: string,
		entry: Delivery<Image>,
		next?: Delivery<Image>,
	) {
		const current = store.getState();
		if (current[key] !== entry) return;
		const copy = { ...current };
		if (next) copy[key] = next;
		else delete copy[key];
		store.setState(copy, true);
	}
	async function submit(
		key: string,
		submission: Omit<Delivery<Image>, "status" | "error">,
		clearDraft: () => void,
		dispatch: () => unknown,
	) {
		const previous = store.getState()[key];
		if (previous && previous.status !== "accepted") return false;
		const entry: Delivery<Image> = { ...submission, status: "pending" };
		store.setState({ [key]: entry });
		try {
			clearDraft();
			await dispatch();
			// The action response and the session stream are independent. Bridge
			// the gap if the response wins, with a bound for a lost subscription.
			const accepted: Delivery<Image> = { ...entry, status: "accepted" };
			replace(key, entry, accepted);
			setTimeout(() => replace(key, accepted), 5000);
			return true;
		} catch (error) {
			replace(key, entry, {
				...entry,
				status: "failed",
				error: error instanceof Error ? error.message : String(error),
			});
			return false;
		}
	}
	return { store, submit, remove: replace };
}
export type LinkedOutbox<Image> = ReturnType<typeof createLinkedOutbox<Image>>;
