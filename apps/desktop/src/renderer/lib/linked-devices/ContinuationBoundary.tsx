import { Button } from "@superset/ui/button";
import { ArrowUpRight, Laptop, LoaderCircle, Monitor } from "lucide-react";
import type { ReactNode } from "react";
import { linkedPane } from "shared/linked-devices";
import { useDeviceLinks } from "./device-state";
import { latestMove, machineName, openMoved } from "./move-actions";

/** A retired pane is an archive. Do not mount its provider on restore. */
export function ContinuationBoundary({
	paneId,
	children,
}: {
	paneId: string;
	children: ReactNode;
}) {
	const key = linkedPane(paneId)?.key ?? paneId;
	const moved = useDeviceLinks((s) => latestMove(paneId, s));
	const pending = useDeviceLinks((s) => s.continuation?.pending === key);
	const name = useDeviceLinks(machineName);
	const isPC = useDeviceLinks((s) => !!s.client);
	if (!moved && !pending) return children;
	const Icon = !moved
		? LoaderCircle
		: moved.target === "desktop"
			? Monitor
			: Laptop;
	const label = moved?.target === "desktop" ? name : "Laptop";
	const available = moved && (moved.target === "desktop" || !isPC);
	return (
		<div className="grid min-h-0 flex-1 place-items-center overflow-auto p-6 text-center text-sm">
			<div className="flex max-w-xs flex-col items-center gap-2">
				<Icon
					className={
						"mb-1 size-6 text-primary " +
						(!moved ? "animate-spin motion-reduce:animate-none" : "")
					}
				/>
				<h3 className="font-medium">
					{moved ? `Continued on ${label}` : "Verifying the handoff"}
				</h3>
				<p className="text-muted-foreground text-xs leading-relaxed">
					{moved
						? "The original conversation is saved here. New messages go to the latest session."
						: "Keep both computers connected while the receiving computer checks the conversation."}
				</p>
				{available && (
					<Button
						size="sm"
						variant="outline"
						className="mt-2"
						onClick={() => openMoved(moved)}
					>
						Open latest session <ArrowUpRight className="size-3.5" />
					</Button>
				)}
			</div>
		</div>
	);
}
