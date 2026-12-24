import { z } from "zod";
import { browserUrlKey } from "./agent-browser";
import {
	previewIdSchema,
	type SessionRef,
	sessionRefSchema,
} from "./linked-devices";
import { isLocalPreviewUrl } from "./local-preview";
import { previewViewport } from "./preview-viewport";

const target = sessionRefSchema
	.pick({ key: true, workspaceId: true, provider: true, sessionId: true })
	.extend({ tabId: previewIdSchema });
const fraction = z.number().min(0).max(1);
const point = { x: fraction, y: fraction };
export const previewAction = z.discriminatedUnion("type", [
	z.object({ type: z.literal("click"), ...point }).strict(),
	z
		.object({
			type: z.literal("scroll"),
			...point,
			deltaX: z.number().min(-1600).max(1600),
			deltaY: z.number().min(-1600).max(1600),
		})
		.strict(),
	z
		.object({
			type: z.literal("key"),
			key: z.enum([
				"Enter",
				"Escape",
				"Tab",
				"ArrowUp",
				"ArrowDown",
				"ArrowLeft",
				"ArrowRight",
				"Home",
				"End",
				"PageUp",
				"PageDown",
				" ",
			]),
		})
		.strict(),
	z.object({ type: z.enum(["reload", "back", "forward"]) }).strict(),
]);
export type PreviewAction = z.infer<typeof previewAction>;
export const frameRequest = target
	.extend({
		viewport: previewViewport.optional(),
		previous: z
			.string()
			.regex(/^[0-9a-f]{64}$/)
			.optional(),
	})
	.strict();
export const actionRequest = target
	.extend({ page: z.uuid(), action: previewAction })
	.strict();
export type PreviewTarget = z.infer<typeof target>;
export const previewFrame = z
	.object({
		page: z.uuid(),
		digest: z.string().regex(/^[0-9a-f]{64}$/),
		image: z
			.string()
			.max(1_500_000)
			.regex(/^data:image\/(?:jpeg|png);base64,/)
			.optional(),
		label: z.string().max(300),
		back: z.boolean(),
		forward: z.boolean(),
	})
	.strict();
export type PreviewFrame = z.infer<typeof previewFrame>;

export function resolvePreviewTarget(input: PreviewTarget, ref?: SessionRef) {
	if (
		!ref ||
		!["claude", "codex"].includes(ref.provider) ||
		ref.workspaceId !== input.workspaceId ||
		ref.key !== input.key ||
		ref.provider !== input.provider ||
		ref.sessionId !== input.sessionId ||
		!ref.previews?.some((t) => t.tabId === input.tabId)
	)
		throw new Error("This preview has closed or its conversation has changed.");
	return `${ref.provider}:${ref.key}`;
}

/** Only the site label crosses the link. Leave account verification on its
 * host, and never expose a saved preview's private origin or URL parameters. */
export function previewLabel(value: string) {
	if (isLocalPreviewUrl(value)) return "Saved preview";
	if (!browserUrlKey(value)) return null;
	const url = new URL(value);
	if (
		/^(accounts|login|signin|auth)\./i.test(url.hostname) ||
		/\/(?:oauth2?|authorize|auth|login|log-in|sign-in|signin|password|checkout)(?:\/|$)/i.test(
			url.pathname,
		)
	)
		return null;
	return url.host.slice(0, 300);
}
