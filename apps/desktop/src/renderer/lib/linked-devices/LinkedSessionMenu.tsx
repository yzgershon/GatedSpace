import {
	ContextMenu,
	ContextMenuContent,
	ContextMenuItem,
	ContextMenuTrigger,
} from "@superset/ui/context-menu";
import { toast } from "@superset/ui/sonner";
import { Copy, Pencil } from "lucide-react";
import type { ReactElement } from "react";
import { useCopyToClipboard } from "renderer/hooks/useCopyToClipboard";
import { linkedPane } from "shared/linked-devices";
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
	if (!paneId || !linkedPane(paneId)) return children;
	return (
		<ContextMenu>
			<ContextMenuTrigger
				asChild
				onKeyDown={(event) => {
					if (event.key === "F2") {
						event.preventDefault();
						event.stopPropagation();
						requestSessionRename(paneId);
					}
				}}
			>
				{children}
			</ContextMenuTrigger>
			<ContextMenuContent onCloseAutoFocus={(event) => event.preventDefault()}>
				<ContextMenuItem onSelect={() => requestSessionRename(paneId)}>
					<Pencil className="mr-2 size-4" />
					Rename session
				</ContextMenuItem>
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
