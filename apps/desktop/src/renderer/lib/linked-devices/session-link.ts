import { TRPCClientError, type TRPCLink } from "@trpc/client";
import type { AnyRouter } from "@trpc/server";
import { observable } from "@trpc/server/observable";
import type { LinkedEvent } from "main/lib/linked-devices/client";
import { linkedPane } from "shared/linked-devices";

const providers =
	/^(?:codexSession|claudeSession|geminiSession|ollama|sessionQueue)\./;
export function mapLinkedResult(value: unknown, paneId: string) {
	if (
		value &&
		typeof value === "object" &&
		"key" in value &&
		value.key === linkedPane(paneId)?.key
	)
		return { ...value, key: paneId };
	return value;
}

/** Local IDs and linked IDs must never share drafts, caches or a controller.
 * A linked operation always goes through the paired main-process connection,
 * including during a network loss or after a device has been forgotten. */
export function linkedSessionLink<
	TRouter extends AnyRouter,
>(): TRPCLink<TRouter> {
	return () =>
		({ op, next }) => {
			if (
				!providers.test(op.path) ||
				!op.input ||
				typeof op.input !== "object" ||
				!("key" in op.input)
			)
				return next(op);
			const paneId = op.input.key;
			if (typeof paneId !== "string" || !paneId.startsWith("linked_"))
				return next(op);
			const ref = linkedPane(paneId);
			if (!ref)
				return observable((observer) =>
					observer.error(
						TRPCClientError.from<TRouter>(new Error("Invalid linked session.")),
					),
				);
			const observing = op.type === "subscription";
			const input = {
				machineId: ref.machineId,
				path: op.path,
				requestId: crypto.randomUUID(),
				input: {
					...op.input,
					key: ref.key,
					workspaceId: ref.workspaceId,
					...(op.path === "codexSession.stream" ||
					op.path === "codexSession.earlier"
						? { deferDetails: true }
						: {}),
				},
			};
			return observable((observer) =>
				next({
					...op,
					type: observing ? "subscription" : "mutation",
					path: observing ? "linkedDevices.observe" : "linkedDevices.forward",
					input,
				}).subscribe({
					next(result) {
						if (
							result.result.type !== "data" &&
							result.result.type !== undefined
						)
							return observer.next(result);
						let value = result.result.data;
						if (observing) {
							const event = value as LinkedEvent;
							if (event.type === "error")
								return observer.error(
									TRPCClientError.from<TRouter>(new Error(event.message)),
								);
							value = event.value;
						}
						observer.next({
							...result,
							result: {
								...result.result,
								data: mapLinkedResult(value, paneId),
							},
						});
					},
					error: (err) => observer.error(err),
					complete: () => observer.complete(),
				}),
			);
		};
}
