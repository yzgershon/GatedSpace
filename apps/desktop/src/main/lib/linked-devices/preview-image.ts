import type { NativeImage } from "electron";
import type { PreviewViewport } from "shared/preview-viewport";

// A 1.1 MB image plus base64 and metadata must fit the existing link envelope.
const MAX_BYTES = 1_100_000;

export function matchesRaster(image: NativeImage, viewport: PreviewViewport) {
	const { width, height } = image.getSize();
	// Electron rounds fractional desktop scale factors to a whole device pixel.
	return (
		Math.abs(width - viewport.width * viewport.density) <= 3 &&
		Math.abs(height - viewport.height * viewport.density) <= 3
	);
}

/** Prefer lossless text and line art. Spend fewer bits on a complex photo
 * before reducing the raster size, without changing the CSS layout. */
export function encodePreview(image: NativeImage, responsive: boolean) {
	if (responsive) {
		const bytes = image.toPNG();
		if (bytes.length && bytes.length <= MAX_BYTES)
			return { mime: "image/png", bytes };
	} else {
		// Older clients accept JPEG only, and have no viewport negotiation.
		const { width, height } = image.getSize();
		const ratio = Math.min(1, 1440 / width, 1800 / height);
		if (ratio < 1)
			image = image.resize({
				width: Math.max(1, Math.round(width * ratio)),
				quality: "best",
			});
	}
	for (const quality of [94, 84, 70]) {
		const bytes = image.toJPEG(quality);
		if (bytes.length && bytes.length <= MAX_BYTES)
			return { mime: "image/jpeg", bytes };
	}
	const { width, height } = image.getSize();
	const scale = Math.min(1, Math.sqrt(1_000_000 / (width * height)));
	const bytes = image
		.resize({ width: Math.max(1, Math.floor(width * scale)), quality: "best" })
		.toJPEG(75);
	if (!bytes.length || bytes.length > MAX_BYTES)
		throw new Error("This preview frame is too large. Try a smaller preview.");
	return { mime: "image/jpeg", bytes };
}
