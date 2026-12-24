import { expect, mock, test } from "bun:test";
import { createLinkedOutbox } from "./linked-delivery";

const submission = {
	draft: { text: "Look at this", images: ["image.png"] },
	queued: false,
	messageId: "previous",
};

test("feedback and clearing the old draft precede the network, and Enter cannot send it twice", async () => {
	const outbox = createLinkedOutbox<string>();
	const ack = Promise.withResolvers<void>();
	const clear = mock(() => {});
	const dispatch = mock(() => ack.promise);
	const sent = outbox.submit("one", submission, clear, dispatch);
	expect(outbox.store.getState().one).toEqual({
		...submission,
		status: "pending",
	});
	expect(clear).toHaveBeenCalledTimes(1);
	expect(await outbox.submit("one", submission, clear, dispatch)).toBe(false);
	expect(dispatch).toHaveBeenCalledTimes(1);
	expect(clear).toHaveBeenCalledTimes(1);
	ack.resolve();
	expect(await sent).toBe(true);
	expect(outbox.store.getState().one.status).toBe("accepted");
});

test("a stale receipt cannot erase the next submission or another pane's queue", async () => {
	const { submit, store, remove } = createLinkedOutbox<string>();
	const noop = () => {};
	await submit("one", submission, noop, noop);
	const receipt = store.getState().one;
	const ack = Promise.withResolvers<void>();
	const next = submit(
		"one",
		{ ...submission, messageId: "now" },
		noop,
		() => ack.promise,
	);
	await submit(
		"two",
		{ ...submission, queued: true, queueId: "old" },
		noop,
		noop,
	);
	remove("one", receipt);
	expect(store.getState().one.status).toBe("pending");
	expect(store.getState().two).toMatchObject({
		queued: true,
		status: "accepted",
	});
	ack.resolve();
	await next;
	remove("one", store.getState().one);
	expect(store.getState().one).toBeUndefined();
	expect(store.getState().two.queueId).toBe("old");
});

test("a disconnect keeps the exact attachment and text until recovery, without retrying", async () => {
	const outbox = createLinkedOutbox<string>();
	const dispatch = mock(async () => {
		throw new Error("offline");
	});
	expect(await outbox.submit("one", submission, () => {}, dispatch)).toBe(
		false,
	);
	const failure = outbox.store.getState().one;
	expect(failure).toEqual({
		...submission,
		status: "failed",
		error: "offline",
	});
	expect(await outbox.submit("one", submission, () => {}, dispatch)).toBe(
		false,
	);
	expect(dispatch).toHaveBeenCalledTimes(1);
	outbox.remove("one", failure);
	expect(outbox.store.getState()).toEqual({});
});
