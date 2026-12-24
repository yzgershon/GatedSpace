import { toast } from "@superset/ui/sonner";
import {
	ArrowLeft,
	ArrowRight,
	LoaderCircle,
	Monitor,
	MonitorOff,
	RefreshCw,
	ZoomIn,
	ZoomOut,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { electronTrpcClient } from "renderer/lib/trpc-client";
import { useSlotElement } from "renderer/routes/_authenticated/_dashboard/v2-workspace/$workspaceId/hooks/useSlotElement";
import { linkedPane } from "shared/linked-devices";
import {
	type PreviewAction,
	type PreviewTarget,
	previewAction,
} from "shared/linked-preview";
import { measureViewport } from "shared/preview-viewport";
import { useDeviceLinks } from "./device-state";
import { type PreviewState, streamPreview } from "./preview-stream";

const control =
	"grid size-7 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-40 disabled:pointer-events-none";

function Notice({ message, retry }: { message: string; retry?: () => void }) {
	return (
		<output className="flex h-full flex-col items-center justify-center gap-3 px-5 text-center text-sm text-muted-foreground">
			<MonitorOff className="size-6" aria-hidden />
			<span className="select-text cursor-text wrap-anywhere">{message}</span>
			{retry && (
				<button
					type="button"
					className="rounded-md border px-3 py-1.5 text-foreground hover:bg-accent focus-visible:ring-1 focus-visible:ring-ring"
					onClick={retry}
				>
					Try again
				</button>
			)}
		</output>
	);
}

export function LinkedPreviewPane({
	paneId,
	owner,
	tabId,
}: {
	paneId: string;
	owner: string;
	tabId: string;
}) {
	const link = linkedPane(owner);
	const { desktop, catalog, online } = useDeviceLinks();
	if (
		!link ||
		!desktop ||
		desktop.machineId !== link.machineId ||
		!online ||
		catalog?.machineId !== link.machineId
	)
		return (
			<Notice
				message={`Reconnect to ${desktop?.name ?? "the desktop"} to see this preview.`}
			/>
		);
	if (!catalog.supportsPreviews)
		return (
			<Notice
				message={`Update GatedSpace on ${desktop.name} to see previews.`}
			/>
		);
	const ref = catalog.sessions.find(
		(s) => s.key === link.key && s.workspaceId === link.workspaceId,
	);
	const tab = ref?.previews?.find((p) => p.tabId === tabId);
	if (!ref || !tab)
		return (
			<Notice message={`This preview is no longer open on ${desktop.name}.`} />
		);
	return (
		<Viewer
			key={[desktop.cacheId, owner, tabId, ref.sessionId].join(":")}
			paneId={paneId}
			responsive={!!catalog.supportsPreviewViewport}
			machineId={link.machineId}
			host={desktop.name}
			title={tab.title}
			target={{
				key: link.key,
				workspaceId: link.workspaceId,
				provider: ref.provider,
				sessionId: ref.sessionId,
				tabId,
			}}
		/>
	);
}

function Viewer({
	paneId,
	responsive,
	host,
	title,
	machineId,
	target,
}: {
	paneId: string;
	host: string;
	title: string;
	machineId: string;
	responsive: boolean;
	target: PreviewTarget;
}) {
	const slot = useSlotElement(`linked-controls-${paneId}`);
	const root = useRef<HTMLDivElement>(null);
	const surface = useRef<HTMLDivElement>(null);
	const image = useRef<HTMLImageElement>(null);
	const stream = useRef<ReturnType<typeof streamPreview> | null>(null);
	const [{ frame, error }, setState] = useState<PreviewState>({});
	const [zoom, setZoom] = useState(false);
	const { key, workspaceId, provider, sessionId, tabId } = target;
	useEffect(() => {
		const node = root.current;
		const area = surface.current;
		if (!node || !area) return;
		let visible = false;
		const update = () => {
			if (
				!visible ||
				document.hidden ||
				!area.clientWidth ||
				!area.clientHeight ||
				node?.closest("[inert],[aria-hidden=true]")
			) {
				stream.current?.stop();
				stream.current = null;
				setState({});
				return;
			}
			const viewport = responsive
				? measureViewport(
						area.clientWidth,
						area.clientHeight,
						window.devicePixelRatio,
					)
				: undefined;
			if (!stream.current) {
				stream.current = streamPreview(
					machineId,
					{ key, workspaceId, provider, sessionId, tabId },
					(op) => electronTrpcClient.linkedDevices.forward.mutate(op),
					setState,
					(message) =>
						toast.error("Preview action failed", { description: message }),
					viewport,
				);
			} else if (viewport) stream.current.resize(viewport);
		};
		const resize = new ResizeObserver(update);
		resize.observe(area);
		window.addEventListener("resize", update);
		const observer = new IntersectionObserver(([entry]) => {
			visible = entry.isIntersecting;
			update();
		});
		observer.observe(node);
		const hidden = new MutationObserver(update);
		for (
			let ancestor: HTMLElement | null = node;
			ancestor;
			ancestor = ancestor.parentElement
		)
			hidden.observe(ancestor, {
				attributes: true,
				attributeFilter: ["inert", "aria-hidden"],
			});
		document.addEventListener("visibilitychange", update);
		return () => {
			resize.disconnect();
			window.removeEventListener("resize", update);
			observer.disconnect();
			hidden.disconnect();
			document.removeEventListener("visibilitychange", update);
			stream.current?.stop();
			stream.current = null;
		};
	}, [machineId, workspaceId, key, provider, sessionId, tabId, responsive]);

	function send(action: PreviewAction) {
		if (frame) stream.current?.input(frame.page, action);
	}
	function position(clientX: number, clientY: number) {
		const rect = image.current?.getBoundingClientRect();
		if (
			!rect?.width ||
			!rect.height ||
			clientX < rect.left ||
			clientX > rect.right ||
			clientY < rect.top ||
			clientY > rect.bottom
		)
			return;
		return {
			x: (clientX - rect.left) / rect.width,
			y: (clientY - rect.top) / rect.height,
		};
	}
	const controls = (
		<div className="flex h-full w-full min-w-0 items-center gap-0.5">
			<button
				type="button"
				aria-label="Back"
				title="Back"
				className={control}
				disabled={!frame?.back}
				onClick={() => send({ type: "back" })}
			>
				<ArrowLeft className="size-4" />
			</button>
			<button
				type="button"
				aria-label="Forward"
				title="Forward"
				className={control}
				disabled={!frame?.forward}
				onClick={() => send({ type: "forward" })}
			>
				<ArrowRight className="size-4" />
			</button>
			<button
				type="button"
				aria-label="Reload preview"
				title="Reload preview"
				className={control}
				disabled={!frame}
				onClick={() => send({ type: "reload" })}
			>
				<RefreshCw className="size-3.5" />
			</button>
			<div
				title={`${host} · ${title}`}
				className="mx-1 flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-md bg-muted/60 px-2 text-xs"
			>
				<Monitor className="size-3.5 shrink-0 text-teal-500" aria-hidden />
				<span className="truncate font-medium">{host}</span>
				<span className="truncate text-muted-foreground">{frame?.label}</span>
			</div>
			<button
				type="button"
				aria-label={zoom ? "Fit preview" : "Enlarge preview"}
				title={zoom ? "Fit preview" : "Enlarge preview"}
				className={control}
				disabled={!frame}
				onClick={() => setZoom(!zoom)}
			>
				{zoom ? <ZoomOut className="size-4" /> : <ZoomIn className="size-4" />}
			</button>
		</div>
	);
	return (
		<div ref={root} className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
			{slot ? (
				createPortal(controls, slot)
			) : (
				<div className="h-10 shrink-0">{controls}</div>
			)}
			<div
				ref={surface}
				className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
			>
				{error ? (
					<Notice message={error} retry={() => stream.current?.retry()} />
				) : !frame ? (
					<output className="flex flex-1 items-center justify-center gap-2 text-sm text-muted-foreground">
						<LoaderCircle className="size-4 motion-safe:animate-spin" />
						Opening preview…
					</output>
				) : (
					<div className="min-h-0 min-w-0 flex-1 overflow-auto overscroll-contain bg-black/15">
						<button
							type="button"
							aria-label={`Interact with ${title} on ${host}`}
							className={`flex cursor-pointer items-center justify-center focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring ${zoom ? "min-h-full min-w-full" : "h-full w-full"}`}
							onClick={(e) => {
								if (e.detail === 0) {
									send({ type: "key", key: "Enter" });
									return;
								}
								const point = position(e.clientX, e.clientY);
								if (point) send({ type: "click", ...point });
							}}
							onWheel={(e) => {
								if (zoom || e.ctrlKey || e.metaKey) return;
								const point = position(e.clientX, e.clientY);
								const scale =
									e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 500 : 1;
								if (point)
									send({
										type: "scroll",
										...point,
										deltaX: e.deltaX * scale,
										deltaY: e.deltaY * scale,
									});
							}}
							onKeyDown={(e) => {
								if (e.key === "Tab" || e.ctrlKey || e.metaKey || e.altKey)
									return;
								const action = previewAction.safeParse({
									type: "key",
									key: e.key,
								});
								if (action.success) {
									e.preventDefault();
									e.stopPropagation();
									send(action.data);
								}
							}}
						>
							<img
								ref={image}
								src={frame.image}
								draggable={false}
								alt={title}
								className={
									zoom
										? "max-w-none shrink-0"
										: responsive
											? "h-full w-full"
											: "max-h-full max-w-full object-contain"
								}
							/>
						</button>
					</div>
				)}
			</div>
		</div>
	);
}
