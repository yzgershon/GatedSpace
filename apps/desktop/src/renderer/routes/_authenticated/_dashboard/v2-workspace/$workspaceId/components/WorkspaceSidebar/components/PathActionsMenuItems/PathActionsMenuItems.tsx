import {
	ContextMenuItem,
	ContextMenuSeparator,
} from "@superset/ui/context-menu";
import {
	DropdownMenuItem,
	DropdownMenuSeparator,
} from "@superset/ui/dropdown-menu";
import { toast } from "@superset/ui/sonner";
import { Clipboard, Copy, FolderOpen } from "lucide-react";
import { useCopyToClipboard } from "renderer/hooks/useCopyToClipboard";
import { electronTrpcClient } from "renderer/lib/trpc-client";
import { useWorkspace } from "renderer/routes/_authenticated/_dashboard/v2-workspace/providers/WorkspaceProvider";

interface PathActionsMenuItemsProps {
	absolutePath: string;
	relativePath?: string;
	menuType?: "context" | "dropdown";
}

export function PathActionsMenuItems({
	absolutePath,
	relativePath,
	menuType = "context",
}: PathActionsMenuItemsProps) {
	const { copyToClipboard } = useCopyToClipboard();
	const { isLocal } = useWorkspace();

	const handleCopy = (path: string, successMessage: string) => {
		toast.promise(copyToClipboard(path), {
			success: successMessage,
			error: (err: unknown) =>
				`Failed to copy path: ${err instanceof Error ? err.message : "Unknown error"}`,
		});
	};

	const handleRevealInFinder = async () => {
		if (!isLocal) return;
		try {
			await electronTrpcClient.external.openInFinder.mutate(absolutePath);
		} catch (error) {
			toast.error(
				`Failed to reveal in File Explorer: ${error instanceof Error ? error.message : "Unknown error"}`,
			);
		}
	};

	if (menuType === "dropdown") {
		return (
			<>
				{isLocal && (
					<>
						<DropdownMenuItem onSelect={handleRevealInFinder}>
							<FolderOpen />
							Reveal in File Explorer
						</DropdownMenuItem>
						<DropdownMenuSeparator />
					</>
				)}
				<DropdownMenuItem
					onSelect={() => handleCopy(absolutePath, "Path copied")}
				>
					<Clipboard />
					Copy Path
				</DropdownMenuItem>
				{relativePath && (
					<DropdownMenuItem
						onSelect={() => handleCopy(relativePath, "Relative path copied")}
					>
						<Copy />
						Copy Relative Path
					</DropdownMenuItem>
				)}
			</>
		);
	}

	return (
		<>
			{isLocal && (
				<>
					<ContextMenuItem onSelect={handleRevealInFinder}>
						<FolderOpen />
						Reveal in File Explorer
					</ContextMenuItem>
					<ContextMenuSeparator />
				</>
			)}
			<ContextMenuItem onSelect={() => handleCopy(absolutePath, "Path copied")}>
				<Clipboard />
				Copy Path
			</ContextMenuItem>
			{relativePath && (
				<ContextMenuItem
					onSelect={() => handleCopy(relativePath, "Relative path copied")}
				>
					<Copy />
					Copy Relative Path
				</ContextMenuItem>
			)}
		</>
	);
}
