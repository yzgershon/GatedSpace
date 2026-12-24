import {
	type BrowserPreviewMode,
	type BrowserPreviewOrientation,
	browserPreviewSize,
} from "shared/browser-preview";
import type { PreviewViewport } from "shared/preview-viewport";

export interface PreviewRect {
	left: number;
	top: number;
	width: number;
	height: number;
}

/** Normally Chromium scales the guest. During a linked view, preserve its full
 * raster for capture and fit only the desktop's copy into its placeholder. */
export function previewLayout(
	rect: PreviewRect,
	clips: PreviewRect[],
	mode: BrowserPreviewMode,
	orientation: BrowserPreviewOrientation,
	viewport?: PreviewViewport,
	paintScale = 1,
) {
	const size = viewport ?? browserPreviewSize(mode, orientation);
	const scale = size
		? Math.min(
				viewport ? Number.POSITIVE_INFINITY : 1,
				Math.max(0, rect.width) / size.width,
				Math.max(0, rect.height) / size.height,
			)
		: 1;
	const width = size ? size.width * scale : rect.width;
	const height = size ? size.height * scale : rect.height;
	const left = rect.left + (rect.width - width) / 2;
	const top = rect.top + (size ? Math.min(16, (rect.height - height) / 2) : 0);
	const clip = clips.reduce(
		(area, next) => ({
			left: Math.max(area.left, next.left),
			top: Math.max(area.top, next.top),
			right: Math.min(area.right, next.left + next.width),
			bottom: Math.min(area.bottom, next.top + next.height),
		}),
		{ left, top, right: left + width, bottom: top + height },
	);
	const transform = viewport && scale ? scale / paintScale : 1;
	const inset = (value: number) => Math.max(0, value) / transform;
	return {
		left,
		top,
		width,
		height,
		transform,
		scale,
		visible:
			width > 1 &&
			height > 1 &&
			clip.right > clip.left &&
			clip.bottom > clip.top,
		clipPath: `inset(${inset(clip.top - top)}px ${inset(left + width - clip.right)}px ${inset(top + height - clip.bottom)}px ${inset(clip.left - left)}px)`,
	};
}
