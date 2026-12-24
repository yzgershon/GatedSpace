import { observable } from "@trpc/server/observable";
import { session } from "electron";
import { installAgentBrowserAdapter } from "main/lib/browser/agent-browser-adapter";
import {
	agentBrowserService,
	type BrowserOpenRequest,
} from "main/lib/browser/agent-browser-service";
import { browserManager } from "main/lib/browser/browser-manager";
import { applyBrowserPreview } from "main/lib/browser/browser-preview";
import { localPreviews } from "main/lib/browser/local-previews";
import { openInChrome } from "main/lib/browser/open-in-chrome";
import { resolvePageFavicon } from "main/lib/browser/page-favicon";
import { browserPanelResultSchema } from "shared/agent-browser";
import { BROWSER_PREVIEW_MODES } from "shared/browser-preview";
import { BROWSER_SCRIPT_NAMES, getBrowserScript } from "shared/browser-scripts";
import { previewViewport } from "shared/preview-viewport";
import { z } from "zod";
import { publicProcedure, router } from "../..";

export const createBrowserRouter = () => {
	installAgentBrowserAdapter();
	return router({
		favicon: publicProcedure
			.input(
				z.object({
					paneId: z.string(),
					pageUrl: z.string().max(8000),
					candidates: z.array(z.string().max(750000)).max(12).optional(),
				}),
			)
			.mutation(async ({ input }) => {
				const wc = browserManager.getWebContents(input.paneId);
				return {
					faviconUrl: wc
						? await resolvePageFavicon(wc, input.pageUrl, input.candidates)
						: null,
				};
			}),
		openInChrome: publicProcedure
			.input(z.object({ url: z.string().max(8000) }))
			.mutation(({ input }) => openInChrome(input.url)),
		resolveLocalPreview: publicProcedure
			.input(z.object({ url: z.string().max(8000) }))
			.mutation(async ({ input }) => ({
				url: await localPreviews().resolveUrl(
					input.url,
					agentBrowserService.workspaceDirectories(),
				),
			})),
		agentOpenRequests: publicProcedure
			.input(z.object({ workspaceId: z.string() }))
			.subscription(({ input }) =>
				observable<BrowserOpenRequest>((emit) => {
					const listener = (request: BrowserOpenRequest) => {
						if (request.workspaceId === input.workspaceId) emit.next(request);
					};
					agentBrowserService.on("open", listener);
					for (const request of agentBrowserService.requests(input.workspaceId))
						emit.next(request);
					return () => {
						agentBrowserService.off("open", listener);
					};
				}),
			),
		agentOpened: publicProcedure
			.input(
				z.object({
					requestId: z.string(),
					workspaceId: z.string(),
					result: browserPanelResultSchema.optional(),
					error: z.string().optional(),
				}),
			)
			.mutation(({ input }) => {
				agentBrowserService.acknowledge(
					input.requestId,
					input.workspaceId,
					input.result,
					input.error,
				);
				return { success: true };
			}),
		register: publicProcedure
			.input(z.object({ paneId: z.string(), webContentsId: z.number() }))
			.mutation(({ input }) => {
				browserManager.register(input.paneId, input.webContentsId);
				return { success: true };
			}),

		unregister: publicProcedure
			.input(z.object({ paneId: z.string() }))
			.mutation(({ input }) => {
				browserManager.unregister(input.paneId);
				return { success: true };
			}),

		setPreview: publicProcedure
			.input(
				z
					.object({
						paneId: z.string(),
						mode: z.enum(BROWSER_PREVIEW_MODES),
						orientation: z.enum(["portrait", "landscape"]),
						scale: z.number().finite().min(0.01).max(4),
						viewport: previewViewport.optional(),
					})
					.refine((config) => config.viewport || config.scale <= 1),
			)
			.mutation(({ input }) => {
				const wc = browserManager.getWebContents(input.paneId);
				if (!wc || wc.isDestroyed()) return { success: false };
				applyBrowserPreview(wc, input);
				return { success: true };
			}),

		navigate: publicProcedure
			.input(z.object({ paneId: z.string(), url: z.string() }))
			.mutation(({ input }) => {
				browserManager.navigate(input.paneId, input.url);
				return { success: true };
			}),

		goBack: publicProcedure
			.input(z.object({ paneId: z.string() }))
			.mutation(({ input }) => {
				const wc = browserManager.getWebContents(input.paneId);
				if (wc?.canGoBack()) wc.goBack();
				return { success: true };
			}),

		goForward: publicProcedure
			.input(z.object({ paneId: z.string() }))
			.mutation(({ input }) => {
				const wc = browserManager.getWebContents(input.paneId);
				if (wc?.canGoForward()) wc.goForward();
				return { success: true };
			}),

		reload: publicProcedure
			.input(z.object({ paneId: z.string(), hard: z.boolean().optional() }))
			.mutation(({ input }) => {
				const wc = browserManager.getWebContents(input.paneId);
				if (!wc) return { success: false };
				if (input.hard) {
					wc.reloadIgnoringCache();
				} else {
					wc.reload();
				}
				return { success: true };
			}),

		screenshot: publicProcedure
			.input(z.object({ paneId: z.string() }))
			.mutation(async ({ input }) => {
				const base64 = await browserManager.screenshot(input.paneId);
				return { base64 };
			}),

		/**
		 * Runs one of a fixed set of scripts (see shared/browser-scripts).
		 *
		 * This used to take the script text itself, which made it arbitrary
		 * code execution inside whatever page the pane had loaded — including a
		 * site the user is signed in to — for anything able to make a tRPC
		 * call. There was only ever one caller passing one constant, so the
		 * caller names the script and the text lives here.
		 */
		evaluateScript: publicProcedure
			.input(
				z.object({
					paneId: z.string(),
					script: z.enum(BROWSER_SCRIPT_NAMES),
				}),
			)
			.mutation(async ({ input }) => {
				const result = await browserManager.evaluateJS(
					input.paneId,
					getBrowserScript(input.script),
				);
				return { result };
			}),

		getConsoleLogs: publicProcedure
			.input(z.object({ paneId: z.string() }))
			.query(({ input }) => {
				return browserManager.getConsoleLogs(input.paneId);
			}),

		consoleStream: publicProcedure
			.input(z.object({ paneId: z.string() }))
			.subscription(({ input }) => {
				return observable<{
					level: string;
					message: string;
					timestamp: number;
				}>((emit) => {
					const handler = (entry: {
						level: string;
						message: string;
						timestamp: number;
					}) => {
						emit.next(entry);
					};
					browserManager.on(`console:${input.paneId}`, handler);
					return () => {
						browserManager.off(`console:${input.paneId}`, handler);
					};
				});
			}),

		onNewWindow: publicProcedure
			.input(z.object({ paneId: z.string() }))
			.subscription(({ input }) => {
				return observable<{ url: string }>((emit) => {
					const handler = (url: string) => {
						emit.next({ url });
					};
					browserManager.on(`new-window:${input.paneId}`, handler);
					return () => {
						browserManager.off(`new-window:${input.paneId}`, handler);
					};
				});
			}),

		onContextMenuAction: publicProcedure
			.input(z.object({ paneId: z.string() }))
			.subscription(({ input }) => {
				return observable<{ action: string; url: string }>((emit) => {
					const handler = (data: { action: string; url: string }) => {
						emit.next(data);
					};
					browserManager.on(`context-menu-action:${input.paneId}`, handler);
					return () => {
						browserManager.off(`context-menu-action:${input.paneId}`, handler);
					};
				});
			}),

		onClosePane: publicProcedure
			.input(z.object({ paneId: z.string() }))
			.subscription(({ input }) => {
				return observable<void>((emit) => {
					const handler = () => {
						emit.next();
					};
					browserManager.on(`close-pane:${input.paneId}`, handler);
					return () => {
						browserManager.off(`close-pane:${input.paneId}`, handler);
					};
				});
			}),

		onReloadPane: publicProcedure
			.input(z.object({ paneId: z.string() }))
			.subscription(({ input }) => {
				return observable<void>((emit) => {
					const handler = () => {
						emit.next();
					};
					browserManager.on(`reload-pane:${input.paneId}`, handler);
					return () => {
						browserManager.off(`reload-pane:${input.paneId}`, handler);
					};
				});
			}),

		openDevTools: publicProcedure
			.input(z.object({ paneId: z.string() }))
			.mutation(({ input }) => {
				browserManager.openDevTools(input.paneId);
				return { success: true };
			}),

		getPageInfo: publicProcedure
			.input(z.object({ paneId: z.string() }))
			.query(({ input }) => {
				const wc = browserManager.getWebContents(input.paneId);
				if (!wc) return null;
				return {
					url: wc.getURL(),
					title: wc.getTitle(),
					canGoBack: wc.canGoBack(),
					canGoForward: wc.canGoForward(),
					isLoading: wc.isLoading(),
				};
			}),

		clearBrowsingData: publicProcedure
			.input(
				z.object({
					type: z.enum(["cookies", "cache", "storage", "all"]),
				}),
			)
			.mutation(async ({ input }) => {
				const ses = session.fromPartition("persist:superset");
				switch (input.type) {
					case "cookies":
						await ses.clearStorageData({ storages: ["cookies"] });
						break;
					case "cache":
						await ses.clearCache();
						break;
					case "storage":
						await ses.clearStorageData({
							storages: ["localstorage", "indexdb"],
						});
						break;
					case "all":
						await ses.clearStorageData();
						await ses.clearCache();
						break;
				}
				return { success: true };
			}),
	});
};
