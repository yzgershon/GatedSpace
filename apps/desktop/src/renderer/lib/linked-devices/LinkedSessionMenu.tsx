import {
	ContextMenu,
	ContextMenuContent,
	ContextMenuItem,
	ContextMenuSeparator,
	ContextMenuTrigger,
} from "@superset/ui/context-menu";
import { toast } from "@superset/ui/sonner";
import { Copy, Pencil } from "lucide-react";
import { type ReactElement, useState } from "react";
import { useCopyToClipboard } from "renderer/hooks/useCopyToClipboard";
import { linkedPane } from "shared/linked-devices";
import { useDeviceLinks } from "./device-state";
import { optionsForPane } from "./move-actions";
import { requestSessionRename } from "./rename-actions";

export function LinkedSessionMenu({
	paneId,
	title,
	children,
}: {
	paneId?: string;
	title: string;
	children: ReactElement;
}) {
	const { copyToClipboard } = useCopyToClipboard();
	const paired = useDeviceLinks((s) => !!(s.desktop || s.client));
	const [open, setOpen] = useState(false);
	if (!paneId || (!linkedPane(paneId) && !paired)) return children;
	const remote = !!linkedPane(paneId);
	const choices = open ? optionsForPane(paneId, title) : [];
	return (
		<ContextMenu onOpenChange={setOpen}>
			<ContextMenuTrigger
				asChild
				onKeyDown={(event) => {
					if (remote && event.key === "F2") {
						event.preventDefault();
						event.stopPropagation();
						requestSessionRename(paneId);
					}
				}}
			>
				{children}
			</ContextMenuTrigger>
			<ContextMenuContent onCloseAutoFocus={(event) => event.preventDefault()}>
				{choices.map((choice) => (
					<ContextMenuItem
						key={choice.key}
						disabled={choice.disabled}
						onSelect={choice.onSelect}
					>
						<span className="mr-2 [&_svg]:size-4">{choice.icon}</span>
						{choice.label}
					</ContextMenuItem>
				))}
				{choices.length > 0 && <ContextMenuSeparator />}
				{remote && (
					<ContextMenuItem onSelect={() => requestSessionRename(paneId)}>
						<Pencil className="mr-2 size-4" />
						Rename session
					</ContextMenuItem>
				)}
				<ContextMenuItem
					onSelect={() =>
						void copyToClipboard(title)
							.then(() => toast.success("Session name copied"))
							.catch(() => toast.error("Could not copy the session name."))
					}
				>
					<Copy className="mr-2 size-4" />
					Copy session name
				</ContextMenuItem>
			</ContextMenuContent>
		</ContextMenu>
	);
}
