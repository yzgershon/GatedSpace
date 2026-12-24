import { randomUUID } from "node:crypto";
import type { HandoffProgress, MovedSession } from "shared/linked-continuation";
import {
	type SessionRef,
	sessionRefSchema,
	workspaceIdSchema,
} from "shared/linked-devices";
import { z } from "zod";
import {
	type HistoryInput,
	type HistoryOutput,
	HistoryReader,
	HistoryWriter,
	historyChunk,
	historyLimit,
	piece,
} from "./history";
import { assertCanWrite, reservePane } from "./write-guard";

const id = z.uuid();
const size = z.number().int().positive().max(historyLimit);
const offer = z
	.object({
		id,
		source: sessionRefSchema,
		workspaceId: workspaceIdSchema,
		bytes: size,
	})
	.strict();
export type Offer = z.infer<typeof offer>;
export const receipt = z.object({
	id,
	source: sessionRefSchema,
	destination: sessionRefSchema,
	target: z.enum(["laptop", "desktop"]),
	at: z.number().int().nonnegative(),
});
export type Receipt = z.infer<typeof receipt>;
export const journal = z.object({
	received: z.array(receipt).max(512),
	sent: z.array(receipt).max(512),
	pending: offer.optional(),
	adopting: sessionRefSchema.optional(),
});
export type Journal = z.infer<typeof journal>;
const rpc = z.discriminatedUnion("type", [
	z
		.object({
			type: z.literal("export"),
			id,
			source: sessionRefSchema,
			workspaceId: workspaceIdSchema,
		})
		.strict(),
	z.object({ type: z.literal("receive"), offer }).strict(),
	z
		.object({
			type: z.literal("read"),
			id,
			offset: z.number().int().min(0).max(historyLimit),
		})
		.strict(),
	z.object({ type: z.literal("append"), id, part: piece }).strict(),
	z.object({ type: z.literal("prepare"), id }).strict(),
	z.object({ type: z.literal("commit"), id }).strict(),
	z.object({ type: z.literal("confirm"), record: receipt }).strict(),
	z.object({ type: z.literal("abort"), id }).strict(),
	z.object({ type: z.literal("lookup"), id }).strict(),
	z.object({ type: z.literal("pending") }).strict(),
]);
export type HandoffCall = (op: z.infer<typeof rpc>) => Promise<unknown>;

export interface NativeBridge {
	export: (
		ref: SessionRef,
	) => Promise<{ source: SessionRef; input: HistoryInput }>;
	verify: (ref: SessionRef) => Promise<void>;
	import: (incoming: Offer) => Promise<{
		ref: SessionRef;
		output: HistoryOutput;
		verify: () => Promise<void>;
	}>;
	publish: (ref: SessionRef) => void;
}
interface Sending {
	kind: "sending";
	offer: Offer;
	reader: HistoryReader;
	unlock: () => void;
}
interface Receiving {
	kind: "receiving";
	offer: Offer;
	writer: HistoryWriter;
	ref: SessionRef;
	verify: () => Promise<void>;
}
function stale() {
	return new Error(
		"The session changed during handoff. Reopen it and try again.",
	);
}
function same(a: SessionRef, b: SessionRef) {
	return (
		a.key === b.key &&
		a.provider === b.provider &&
		a.workspaceId === b.workspaceId &&
		a.sessionId === b.sessionId
	);
}
function verifyReceipt(job: Offer, record: Receipt) {
	if (
		job.id !== record.id ||
		!same(job.source, record.source) ||
		record.destination.provider !== job.source.provider ||
		record.destination.key === job.source.key ||
		record.destination.workspaceId !== job.workspaceId
	)
		throw stale();
}
export function summarize(record: Receipt): MovedSession {
	return {
		from: record.source.key,
		to: record.destination.key,
		workspaceId: record.destination.workspaceId,
		target: record.target,
		title: record.destination.title,
		at: record.at,
	};
}

/** Two phases: reserve the idle source, then verify and publish an independent
 * native conversation on the destination. A lost reply is reconciled by job
 * ID. No reconnect ever starts an import or submits a prompt. */
export class HandoffDesk {
	private job?: Sending | Receiving;
	private busy = false;
	private closed = false;
	private timer?: ReturnType<typeof setTimeout>;
	private holds = new Map<string, () => void>();
	private guard() {
		if (this.closed) throw new Error("Computer link closed.");
		this.active();
	}
	constructor(
		private side: Receipt["target"],
		private native: NativeBridge,
		private log: Journal,
		private save: (log: Journal) => void,
		private active: () => void,
	) {
		this.restoreHolds();
	}
	get records() {
		return [...this.log.received, ...this.log.sent].sort((a, b) => a.at - b.at);
	}
	get pending() {
		return this.log.pending;
	}
	get adopting() {
		return this.log.adopting;
	}
	adopted(key: string) {
		if (this.log.adopting?.key === key)
			this.store({ ...this.log, adopting: undefined });
	}
	private restoreHolds() {
		const keys = new Map(this.log.sent.map((x) => [x.source.key, x.source]));
		if (this.log.pending)
			keys.set(this.log.pending.source.key, this.log.pending.source);
		for (const [key, unlock] of this.holds)
			if (!keys.has(key)) {
				unlock();
				this.holds.delete(key);
			}
		for (const [key, ref] of keys)
			if (!this.holds.has(key)) this.holds.set(key, reservePane(ref));
	}
	private store(data: Journal) {
		if (this.closed) throw stale();
		const next = journal.parse(data);
		this.save(next);
		this.log = next;
		this.restoreHolds();
	}
	private async reset() {
		clearTimeout(this.timer);
		const job = this.job;
		this.job = undefined;
		if (!job) return;
		if (job.kind === "sending") {
			job.unlock();
			await job.reader.source.close();
		} else await job.writer.destination.abort();
	}
	close() {
		this.closed = true;
		for (const unlock of this.holds.values()) unlock();
		this.holds.clear();
		void this.reset();
	}
	async call(raw: unknown) {
		const op = rpc.parse(raw);
		this.guard();
		if (this.busy) throw new Error("A session handoff is still running.");
		this.busy = true;
		clearTimeout(this.timer);
		try {
			if (op.type === "lookup")
				return this.log.received.find((x) => x.id === op.id) ?? null;
			if (op.type === "pending") return this.log.pending?.id ?? null;
			if (op.type === "abort") {
				if (this.job?.offer.id === op.id) await this.reset();
				if (this.log.pending?.id === op.id)
					this.store({ ...this.log, pending: undefined });
				return true;
			}
			if (op.type === "confirm") {
				const existing = this.log.sent.find((x) => x.id === op.record.id);
				if (existing) return existing;
				if (!this.log.pending || op.record.target === this.side) throw stale();
				verifyReceipt(this.log.pending, op.record);
				this.store({
					...this.log,
					pending: undefined,
					sent: [...this.log.sent.slice(-511), op.record],
				});
				await this.reset();
				return op.record;
			}
			if (op.type === "export" || op.type === "receive") {
				if (this.job || this.log.pending)
					throw new Error(
						"Finish the previous handoff or reconnect the computers first.",
					);
				const key = op.type === "export" ? op.id : op.offer.id;
				if (this.records.some((x) => x.id === key)) throw stale();
				if (op.type === "export") {
					assertCanWrite(
						op.source.key,
						op.source.provider,
						op.source.sessionId,
					);
					const unlock = reservePane(op.source);
					try {
						const { source, input } = await this.native.export(op.source);
						this.guard();
						if (!same(source, op.source)) throw stale();
						const details = offer.parse({
							id: op.id,
							source,
							workspaceId: op.workspaceId,
							bytes: input.bytes,
						});
						this.job = {
							kind: "sending",
							offer: details,
							unlock,
							reader: new HistoryReader(input),
						};
						return details;
					} catch (error) {
						unlock();
						throw error;
					}
				}
				const target = await this.native.import(op.offer);
				try {
					this.guard();
					this.job = {
						kind: "receiving",
						offer: op.offer,
						writer: new HistoryWriter(target.output, op.offer.bytes),
						ref: target.ref,
						verify: target.verify,
					};
					return true;
				} catch (error) {
					await target.output.abort();
					throw error;
				}
			}
			const job = this.job;
			if (!job || op.id !== job.offer.id) throw stale();
			switch (op.type) {
				case "read": {
					if (job.kind !== "sending") throw stale();
					const next = await job.reader.next(op.offset);
					this.guard();
					return next;
				}
				case "append": {
					if (job.kind !== "receiving") throw stale();
					return await job.writer.accept(op.part);
				}
				case "prepare": {
					if (job.kind !== "sending") throw stale();
					await job.reader.source.check();
					await this.native.verify(job.offer.source);
					this.guard();
					this.store({ ...this.log, pending: job.offer });
					return true;
				}
				case "commit": {
					if (job.kind !== "receiving") throw stale();
					await job.writer.finish();
					this.guard();
					await job.verify();
					this.guard();
					const result: Receipt = {
						id: op.id,
						source: job.offer.source,
						destination: job.ref,
						target: this.side,
						at: Date.now(),
					};
					verifyReceipt(job.offer, result);
					this.store({
						...this.log,
						adopting: job.ref,
						received: [...this.log.received.slice(-511), result],
					});
					this.job = undefined;
					this.native.publish(job.ref);
					return result;
				}
			}
		} finally {
			this.busy = false;
			if (this.closed) await this.reset();
			else if (this.job)
				this.timer = setTimeout(() => {
					void this.reset();
				}, 120_000);
		}
	}
}

/** The destination is the only authority on whether publication completed.
 * Check its receipt before unlocking a source after a dropped connection. */
export async function recoverHandoff(
	source: HandoffCall,
	destination: HandoffCall,
) {
	const pending = id.nullable().parse(await source({ type: "pending" }));
	if (!pending) return;
	const record = receipt
		.nullable()
		.parse(await destination({ type: "lookup", id: pending }));
	if (record) await source({ type: "confirm", record });
	else {
		await destination({ type: "abort", id: pending });
		await source({ type: "abort", id: pending });
	}
}

export async function continueSession(input: {
	source: SessionRef;
	workspaceId: string;
	target: Receipt["target"];
	local: HandoffCall;
	desktop: HandoffCall;
	update: (progress: HandoffProgress) => void;
	guard: () => void;
}) {
	const id = randomUUID();
	const [src, dst] =
		input.target === "desktop"
			? [input.local, input.desktop]
			: [input.desktop, input.local];
	let bytes = 0,
		total = 0;
	const update = (
		phase: HandoffProgress["phase"],
		extra: Partial<HandoffProgress> = {},
	) =>
		input.update({
			phase,
			id,
			key: input.source.key,
			target: input.target,
			bytes,
			total,
			...extra,
		});
	let committing = false;
	try {
		update("checking");
		input.guard();
		const info = offer.parse(
			await src({
				type: "export",
				id,
				source: input.source,
				workspaceId: input.workspaceId,
			}),
		);
		if (
			info.id !== id ||
			!same(input.source, info.source) ||
			info.workspaceId !== input.workspaceId
		)
			throw stale();
		total = info.bytes;
		input.guard();
		await dst({ type: "receive", offer: info });
		let reported = 0;
		while (bytes < total) {
			input.guard();
			const part = piece.parse(await src({ type: "read", id, offset: bytes }));
			input.guard();
			const ack = await dst({ type: "append", id, part });
			if (ack !== Math.min(bytes + historyChunk, total)) throw stale();
			bytes = ack;
			if (Date.now() - reported > 250 || bytes === total) {
				reported = Date.now();
				update("transferring");
			}
		}
		input.guard();
		update("opening");
		await src({ type: "prepare", id });
		input.guard();
		committing = true;
		const result = receipt.parse(await dst({ type: "commit", id }));
		verifyReceipt(info, result);
		if (result.target !== input.target) throw stale();
		await src({ type: "confirm", record: result });
		update("done", { result: summarize(result) });
		return result;
	} catch (error) {
		let uncertain = committing;
		try {
			if (committing) {
				const result = receipt
					.nullable()
					.parse(await dst({ type: "lookup", id }));
				if (
					result &&
					result.id === id &&
					same(result.source, input.source) &&
					result.target === input.target
				) {
					await src({ type: "confirm", record: result });
					update("done", { result: summarize(result) });
					return result;
				}
				uncertain = false;
			}
			await Promise.allSettled([
				src({ type: "abort", id }),
				dst({ type: "abort", id }),
			]);
		} catch {
			/* On reconnect, check the receipt. Never replay a mutation. */
		}
		const message = uncertain
			? "Reconnect to verify the handoff before sending another message."
			: error instanceof Error
				? error.message.slice(0, 240)
				: "Could not continue this session.";
		update("error", { error: message });
		throw new Error(message);
	}
}
