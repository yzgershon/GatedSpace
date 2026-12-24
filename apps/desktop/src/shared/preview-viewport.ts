import { z } from "zod";

const MAX_EDGE = 4096;
const PIXEL_BUDGET = 4 * 1024 * 1024;
const edge = z.int().min(16).max(MAX_EDGE);

/** Keep the requested layout in CSS pixels. Cap raster cost separately. */
export const previewViewport = z
	.object({
		width: edge,
		height: edge,
		density: z.number().min(0.5).max(3),
	})
	.strict()
	.refine(
		({ width, height, density }) =>
			Math.max(width, height) * density <= MAX_EDGE &&
			width * height * density ** 2 <= PIXEL_BUDGET,
	);

export type PreviewViewport = z.infer<typeof previewViewport>;

export function measureViewport(
	width: number,
	height: number,
	pixelRatio: number,
): PreviewViewport {
	const w = Math.max(16, Math.min(MAX_EDGE, Math.round(width)));
	const h = Math.max(16, Math.min(MAX_EDGE, Math.round(height)));
	const density = Math.min(
		3,
		Math.max(1, pixelRatio),
		MAX_EDGE / Math.max(w, h),
		Math.sqrt(PIXEL_BUDGET / (w * h)),
	);
	return { width: w, height: h, density: Math.floor(density * 1000) / 1000 };
}

export function sameViewport(left?: PreviewViewport, right?: PreviewViewport) {
	return (
		left?.width === right?.width &&
		left?.height === right?.height &&
		left?.density === right?.density
	);
}

// An interrupted connection must not leave the desktop permanently resized.
export const VIEWPORT_LEASE_MS = 8_000;
