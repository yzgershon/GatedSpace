import type { LinkedCall } from "shared/linked-devices";
import {
	type PreviewAction,
	type PreviewFrame,
	type PreviewTarget,
	previewFrame,
} from "shared/linked-preview";
import { type PreviewViewport, sameViewport } from "shared/preview-viewport";

export interface PreviewState {
	frame?: PreviewFrame;
	error?: string;
}

/** At most one pull and one input in flight. Discard late replies on hide,
 * reconnect or change of owner. Input is never replayed on a new link. */
export function streamPreview(
	machineId: string,
	target: PreviewTarget,
	call: (op: LinkedCall) => Promise<unknown>,
	display: (state: PreviewState) => void,
	inputError: (message: string) => void,
	initialViewport?: PreviewViewport,
) {
	let viewport = initialViewport;
	let closed = false;
	let pulling = false;
	let acting = false;
	let current: PreviewFrame | undefined;
	let refresh = false;
	let delay = 120;
	let timer: ReturnType<typeof setTimeout>;
	let wheel: Extract<PreviewAction, { type: "scroll" }> | undefined;
	let wheelTimer: ReturnType<typeof setTimeout>;
	const send = (path: string, params: object) =>
		call({
			machineId,
			path,
			requestId: crypto.randomUUID(),
			input: { ...target, ...params },
		});
	const schedule = (ms: number) => {
		clearTimeout(timer);
		if (closed) return;
		if (pulling) {
			refresh = true;
			return;
		}
		timer = setTimeout(pull, ms);
	};
	async function pull() {
		if (closed || pulling) return;
		pulling = true;
		const requested = viewport;
		try {
			const next = previewFrame.parse(
				await send("linkedPreview.frame", {
					previous: current?.digest,
					...(requested ? { viewport: requested } : {}),
				}),
			);
			if (closed || viewport !== requested) return;
			const image =
				next.image ??
				(next.digest === current?.digest ? current.image : undefined);
			if (!image) throw new Error("Waiting for a complete preview.");
			const changed =
				current?.digest !== next.digest ||
				current.page !== next.page ||
				current.back !== next.back ||
				current.forward !== next.forward;
			if (changed) {
				current = { ...next, image };
				display({ frame: current });
			}
			delay = changed ? 140 : Math.min(1800, delay * 1.7);
		} catch (error) {
			if (closed || viewport !== requested) return;
			current = undefined;
			wheel = undefined;
			display({
				error:
					error instanceof Error
						? error.message
						: "Waiting for the desktop browser.",
			});
			delay = Math.min(6000, Math.max(1200, delay * 2));
		} finally {
			pulling = false;
			schedule(refresh ? 45 : delay);
			refresh = false;
		}
	}
	async function act(page: string, action: PreviewAction) {
		if (closed || !current || page !== current.page || acting) return;
		acting = true;
		try {
			await send("linkedPreview.action", { page, action });
		} catch (error) {
			wheel = undefined;
			if (!closed)
				inputError(
					error instanceof Error
						? error.message
						: "Check the desktop before trying again.",
				);
		} finally {
			acting = false;
			delay = 100;
			schedule(45);
		}
	}
	function input(page: string, action: PreviewAction) {
		if (closed || !current || current.page !== page) return;
		if (action.type !== "scroll") {
			clearTimeout(wheelTimer);
			wheel = undefined;
			void act(page, action);
			return;
		}
		const clamp = (n: number) => Math.min(1600, Math.max(-1600, n));
		const first = !wheel;
		wheel = {
			...action,
			deltaX: clamp(action.deltaX + (wheel?.deltaX ?? 0)),
			deltaY: clamp(action.deltaY + (wheel?.deltaY ?? 0)),
		};
		if (first)
			wheelTimer = setTimeout(function flush() {
				if (!wheel || closed) return;
				if (acting) {
					wheelTimer = setTimeout(flush, 50);
					return;
				}
				const pending = wheel;
				wheel = undefined;
				void act(page, pending);
			}, 75);
	}
	void pull();
	return {
		input,
		resize: (next: PreviewViewport) => {
			if (closed || sameViewport(viewport, next)) return;
			viewport = next;
			// Keep the previous picture on screen while dragging, but never
			// dispatch clicks or delayed wheel events against its old layout.
			current = undefined;
			clearTimeout(wheelTimer);
			wheel = undefined;
			delay = 120;
			schedule(70);
		},
		retry: () => schedule(0),
		stop: () => {
			closed = true;
			clearTimeout(timer);
			clearTimeout(wheelTimer);
			current = undefined;
			wheel = undefined;
		},
	};
}
