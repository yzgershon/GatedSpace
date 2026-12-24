import { createHash, randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import type { WebContents } from "electron";
import type { SessionRef } from "shared/linked-devices";
import {
	actionRequest,
	frameRequest,
	type PreviewFrame,
	type PreviewTarget,
	previewLabel,
	resolvePreviewTarget,
} from "shared/linked-preview";
import {
	type PreviewViewport,
	sameViewport,
	VIEWPORT_LEASE_MS,
} from "shared/preview-viewport";
import {
	browserInput,
	clickBrowserPoint,
	pressBrowserKey,
} from "../browser/agent-browser-input";
import type { AgentBrowserService } from "../browser/agent-browser-service";
import { browserDevtoolsPoint } from "../browser/browser-preview";
import { encodePreview, matchesRaster } from "./preview-image";

interface Guest {
	lease: symbol;
	prepared: number;
	url: string;
	page: string;
	viewport?: PreviewViewport;
}

async function capture(wc: WebContents, guest: Guest) {
	let timeout: ReturnType<typeof setTimeout> | undefined;
	try {
		return await Promise.race([
			wc.capturePage(undefined, { stayHidden: true, stayAwake: true }),
			new Promise<never>((_, reject) => {
				timeout = setTimeout(() => {
					guest.prepared = 0;
					reject(new Error("Waiting for the desktop page to paint."));
				}, 4000);
			}),
		]);
	} finally {
		clearTimeout(timeout);
	}
}

/** A background guest can keep the previous compositor surface for seconds
 * after its CSS viewport changes. Request a paint on the embedding compositor
 * with a rectangle wholly outside its surface. Never read or send host pixels.
 * A parked or closing host may ignore this, so bound the wait. */
async function paintResize(wc: WebContents) {
	const host = wc.hostWebContents;
	if (!host || host.isDestroyed()) return;
	try {
		await Promise.race([
			host.capturePage(
				{ x: -8, y: -8, width: 1, height: 1 },
				{ stayHidden: true, stayAwake: false },
			),
			wait(100),
		]);
	} catch {
		// The owned guest and its actual raster are checked again below.
	}
}

/** Serve the existing webview through the paired link. No generic URL fetch,
 * cookies, file paths, shell input or arbitrary JavaScript on the wire. */
export class PreviewRelay {
	private readonly guests = new WeakMap<WebContents, Guest>();
	private readonly busy = new Set<string>();
	constructor(
		private readonly session: (key: string) => SessionRef | undefined,
		private readonly browser: Pick<
			AgentBrowserService,
			"prepareLinked" | "ownsLinked"
		>,
		private readonly contents: (id: string) => WebContents | null,
	) {}

	private check(
		target: PreviewTarget,
		wc: WebContents,
		guest: Guest,
		page: string,
	) {
		const owner = resolvePreviewTarget(target, this.session(target.key));
		if (
			this.contents(target.tabId) !== wc ||
			wc.isDestroyed() ||
			wc.getType() !== "webview" ||
			!this.browser.ownsLinked(
				owner,
				target.workspaceId,
				target.tabId,
				guest.lease,
			) ||
			!page ||
			guest.page !== page ||
			wc.getURL() !== guest.url ||
			this.guests.get(wc) !== guest
		)
			throw new Error("The page changed. Wait for the new preview.");
	}

	private async prepare(
		target: PreviewTarget & { viewport?: PreviewViewport },
	) {
		const owner = resolvePreviewTarget(target, this.session(target.key));
		let wc = this.contents(target.tabId);
		let guest = wc && this.guests.get(wc);
		const resized = !sameViewport(guest?.viewport, target.viewport);
		const elapsed = Date.now() - (guest?.prepared ?? 0);
		if (guest && (resized || (guest.viewport && elapsed >= VIEWPORT_LEASE_MS)))
			guest.page = "";
		if (
			!wc ||
			!guest ||
			resized ||
			!this.browser.ownsLinked(
				owner,
				target.workspaceId,
				target.tabId,
				guest.lease,
			) ||
			elapsed >= (target.viewport ? VIEWPORT_LEASE_MS / 2 : 25_000) ||
			wc.getURL() === "about:blank"
		) {
			const lease = await this.browser.prepareLinked(
				owner,
				target.workspaceId,
				target.tabId,
				target.viewport,
			);
			wc = this.contents(target.tabId);
			if (!wc || wc.isDestroyed() || wc.getType() !== "webview")
				throw new Error("Waiting for the desktop browser.");
			guest = this.guests.get(wc);
			if (!guest) {
				const entry: Guest = { lease, prepared: 0, url: "", page: "" };
				this.guests.set(wc, entry);
				const invalidate = () => {
					entry.page = "";
				};
				wc.on("did-navigate", invalidate);
				wc.on("did-navigate-in-page", invalidate);
				guest = entry;
			}
			if (guest.lease !== lease) guest.page = "";
			guest.lease = lease;
			guest.viewport = target.viewport;
			guest.prepared = Date.now();
		}
		const url = wc.getURL();
		const label = previewLabel(url);
		if (!label)
			throw new Error(
				"Open this page on the desktop. Sign-in and verification stay there.",
			);
		if (guest.url !== url || !guest.page) {
			guest.url = url;
			guest.page = randomUUID();
		}
		this.check(target, wc, guest, guest.page);
		return { wc, guest, label, resized };
	}

	async frame(input: unknown): Promise<PreviewFrame> {
		const target = frameRequest.parse(input);
		if (this.busy.has(target.tabId) || this.busy.size >= 4)
			throw new Error("Waiting for the last preview frame.");
		this.busy.add(target.tabId);
		try {
			const { wc, guest, label, resized } = await this.prepare(target);
			const page = guest.page;
			if (resized && target.viewport) {
				await paintResize(wc);
				this.check(target, wc, guest, page);
			}
			// Chromium may still have the old compositor frame for a few ticks,
			// especially for a parked tab. Never attach it to the new page token.
			const deadline = Date.now() + 3_200;
			let image = await capture(wc, guest);
			this.check(target, wc, guest, page);
			while (target.viewport && !matchesRaster(image, target.viewport)) {
				if (Date.now() > deadline) {
					guest.prepared = 0;
					throw new Error("Waiting for the desktop to resize this preview.");
				}
				await Promise.all([wait(60), paintResize(wc)]);
				this.check(target, wc, guest, page);
				image = await capture(wc, guest);
				this.check(target, wc, guest, page);
			}
			if (image.isEmpty())
				throw new Error("Waiting for the desktop page to paint.");
			const { bytes, mime } = encodePreview(image, !!target.viewport);
			const digest = createHash("sha256").update(bytes).digest("hex");
			return {
				page,
				label,
				digest,
				back: wc.navigationHistory.canGoBack(),
				forward: wc.navigationHistory.canGoForward(),
				image:
					digest === target.previous
						? undefined
						: `data:${mime};base64,${bytes.toString("base64")}`,
			};
		} finally {
			this.busy.delete(target.tabId);
		}
	}

	async act(input: unknown) {
		const target = actionRequest.parse(input);
		const { action, tabId, page } = target;
		const wc = this.contents(tabId);
		const guest = wc && this.guests.get(wc);
		if (
			!wc ||
			!guest ||
			Date.now() - guest.prepared >=
				(guest.viewport ? VIEWPORT_LEASE_MS : 35_000)
		)
			throw new Error("Refresh the preview before interacting.");
		// Focus isolation and debugger setup can yield while the user closes
		// or navigates the tab. Check again at the point of dispatch.
		const validate = () => this.check(target, wc, guest, page);
		validate();
		switch (action.type) {
			case "reload":
				wc.reload();
				break;
			case "back":
				if (wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
				break;
			case "forward":
				if (wc.navigationHistory.canGoForward())
					wc.navigationHistory.goForward();
				break;
			case "key":
				await pressBrowserKey(wc, action.key, validate);
				break;
			case "scroll":
			case "click": {
				const [width, height] = await wc.executeJavaScriptInIsolatedWorld(
					1006,
					[{ code: "[innerWidth, innerHeight]" }],
				);
				validate();
				if (
					guest.viewport &&
					(Math.abs(guest.viewport.width - width) > 1 ||
						Math.abs(guest.viewport.height - height) > 1)
				)
					throw new Error("The preview changed size. Wait for the new frame.");
				const point = {
					x: action.x * Math.max(0, width - 1),
					y: action.y * Math.max(0, height - 1),
				};
				if (action.type === "click")
					await clickBrowserPoint(wc, point, validate);
				else
					await browserInput(wc, async (send) => {
						validate();
						await send("Input.dispatchMouseEvent", {
							type: "mouseWheel",
							...browserDevtoolsPoint(wc, point),
							deltaX: action.deltaX,
							deltaY: action.deltaY,
						});
					});
				break;
			}
		}
		return { ok: true };
	}
}
