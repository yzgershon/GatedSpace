import type { WebContents } from "electron";
import {
	type BrowserPreviewConfig,
	browserPreviewSize,
} from "shared/browser-preview";

const originalUserAgents = new WeakMap<WebContents, string>();
const previewScales = new WeakMap<WebContents, number>();

/** CDP handles page zoom itself, but Electron's device-preview paint scale is external. */
export function browserDevtoolsPoint(
	wc: WebContents,
	point: { x: number; y: number },
) {
	const scale = previewScales.get(wc) ?? 1;
	return { x: point.x * scale, y: point.y * scale };
}

/** Native Chromium emulation keeps the guest's paint and hit targets in the same coordinate space. */
export function applyBrowserPreview(
	wc: WebContents,
	config: BrowserPreviewConfig,
) {
	const size = config.viewport
		? { width: config.viewport.width, height: config.viewport.height }
		: browserPreviewSize(config.mode, config.orientation);
	const originalUserAgent = originalUserAgents.get(wc) ?? wc.getUserAgent();
	originalUserAgents.set(wc, originalUserAgent);
	wc.setUserAgent(
		config.mode === "galaxy-s24"
			? `Mozilla/5.0 (Linux; Android 14; SM-S921B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${process.versions.chrome} Mobile Safari/537.36`
			: originalUserAgent,
	);
	if (!size) {
		wc.disableDeviceEmulation();
		previewScales.delete(wc);
		return;
	}
	if (!config.viewport) wc.setZoomFactor(1);
	wc.enableDeviceEmulation({
		screenPosition: config.mode === "galaxy-s24" ? "mobile" : "desktop",
		screenSize: size,
		viewPosition: { x: 0, y: 0 },
		viewSize: size,
		deviceScaleFactor:
			config.viewport?.density ?? (config.mode === "galaxy-s24" ? 3 : 0),
		scale: config.scale,
	});
	previewScales.set(wc, config.scale);
}
