import {
	Dialog,
	DialogContent,
	DialogTitle,
	DialogTrigger,
} from "@superset/ui/dialog";
import { workspaceTrpc } from "@superset/workspace-client";
import { ImageOff, ZoomIn } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useWorkspace } from "renderer/routes/_authenticated/_dashboard/v2-workspace/providers/WorkspaceProvider";

export default function WorkspaceImage({
	path,
	alt,
}: {
	path: string;
	alt: string;
}) {
	const { workspace, hostReady } = useWorkspace();
	const anchor = useRef<HTMLSpanElement>(null);
	const [visible, setVisible] = useState(false);
	const [broken, setBroken] = useState(false);
	useEffect(() => {
		const target = anchor.current;
		if (!target) return;
		const observer = new IntersectionObserver(
			(entries) => {
				if (entries.some((e) => e.isIntersecting)) {
					setVisible(true);
					observer.disconnect();
				}
			},
			{ rootMargin: "400px" },
		);
		observer.observe(target);
		return () => observer.disconnect();
	}, []);
	const preview = workspaceTrpc.filesystem.previewImage.useQuery(
		{ workspaceId: workspace.id, path },
		{
			enabled: hostReady && visible,
			retry: false,
			staleTime: 60_000,
			gcTime: 60_000,
			refetchOnWindowFocus: false,
		},
	);
	const image = preview.data;
	return (
		<span ref={anchor} className="my-3 block max-w-full">
			{!visible || (preview.isFetching && !image) ? (
				<span className="text-sm text-muted-foreground">Loading image…</span>
			) : !hostReady || !image || broken ? (
				<span className="inline-flex max-w-full items-center gap-2 rounded-md border px-3 py-2 text-xs text-muted-foreground">
					<ImageOff size={15} className="shrink-0" />
					<span
						className="min-w-0 truncate select-text cursor-text"
						title={path}
					>
						{alt} · Image unavailable
					</span>
					<button
						type="button"
						className="text-primary"
						disabled={!hostReady || preview.isFetching}
						onClick={() => {
							setBroken(false);
							void preview.refetch();
						}}
					>
						Retry
					</button>
				</span>
			) : (
				<Dialog>
					<DialogTrigger asChild>
						<button
							type="button"
							className="group relative block max-w-full cursor-zoom-in overflow-hidden rounded-lg border border-border"
							aria-label={`Enlarge ${alt}`}
						>
							<img
								src={image}
								alt={alt}
								decoding="async"
								onError={() => setBroken(true)}
								className="block h-auto max-h-[min(60vh,560px)] max-w-full object-contain"
							/>
							<ZoomIn
								className="absolute right-2 bottom-2 rounded-full bg-black/60 p-1 text-white opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100"
								size={26}
							/>
						</button>
					</DialogTrigger>
					<DialogContent
						aria-describedby={undefined}
						className="w-fit max-w-[95vw] gap-2 p-3 sm:max-w-[95vw]"
					>
						<DialogTitle className="truncate pr-8 text-sm">{alt}</DialogTitle>
						<img
							src={image}
							alt={alt}
							className="mx-auto max-h-[84vh] max-w-full rounded object-contain"
						/>
					</DialogContent>
				</Dialog>
			)}
		</span>
	);
}
