import { Button } from "@superset/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@superset/ui/dialog";
import { Input } from "@superset/ui/input";
import { useQueryClient } from "@tanstack/react-query";
import { Monitor } from "lucide-react";
import { useState } from "react";
import { getHostServiceClientByUrl } from "renderer/lib/host-service-client";
import { hostProjectMetadataKey } from "renderer/react-query/projects/useHostProjects";
import { useHostWorkspaces } from "renderer/routes/_authenticated/providers/HostWorkspacesProvider";
import { workspaceRenameTarget } from "./rename";
import { useDesktopRename } from "./rename-actions";
import { renameDesktopSession, useDeviceLinks } from "./store";

export function DesktopRenameDialog() {
	const target = useDesktopRename();
	return target ? <RenameForm target={target} /> : null;
}

function RenameForm({
	target,
}: {
	target: NonNullable<ReturnType<typeof useDesktopRename.getState>>;
}) {
	const [draft, setDraft] = useState(target.name);
	const [error, setError] = useState("");
	const [saving, setSaving] = useState(false);
	const { workspaces, cache } = useHostWorkspaces();
	const queryClient = useQueryClient();
	const name = draft.trim();
	function close() {
		if (useDesktopRename.getState() === target)
			useDesktopRename.setState(null, true);
	}
	async function save() {
		if (saving || !name || name === target.name) return;
		setError("");
		setSaving(true);
		try {
			if (target.kind === "session") {
				await renameDesktopSession(target.paneId, name, target.ref);
			} else {
				const op = workspaceRenameTarget(
					useDeviceLinks.getState(),
					target.workspace,
					workspaces,
					name,
					target.kind === "project",
				);
				const client = getHostServiceClientByUrl(op.url);
				if (op.kind === "project") {
					await client.project.rename.mutate(op.input);
					await queryClient.invalidateQueries({
						queryKey: hostProjectMetadataKey(op.url),
					});
				} else {
					await client.workspace.update.mutate(op.input);
					cache.invalidateHost(target.workspace.hostId);
				}
			}
			close();
		} catch (error) {
			setError(
				error instanceof Error ? error.message : "Could not save the new name.",
			);
			setSaving(false);
		}
	}
	return (
		<Dialog
			open
			onOpenChange={(open) => {
				if (!open && !saving) close();
			}}
		>
			<DialogContent
				className="sm:max-w-sm"
				onOpenAutoFocus={(event) => {
					event.preventDefault();
					document.getElementById("linked-name")?.focus();
				}}
			>
				<form
					className="grid gap-4"
					onSubmit={(event) => {
						event.preventDefault();
						void save();
					}}
				>
					<DialogHeader>
						<DialogTitle>Rename {target.kind}</DialogTitle>
						<DialogDescription className="flex min-w-0 items-center gap-1.5">
							<Monitor className="size-3.5 shrink-0" aria-hidden />
							<span className="truncate">
								{target.computer} ·{" "}
								{target.kind === "session"
									? "Updates on both computers"
									: "Folder and branch stay the same"}
							</span>
						</DialogDescription>
					</DialogHeader>
					<Input
						id="linked-name"
						aria-label="New name"
						value={draft}
						maxLength={120}
						disabled={saving}
						onFocus={(e) => e.target.select()}
						onChange={(e) => setDraft(e.target.value)}
					/>
					{error && (
						<p role="alert" className="select-text text-sm text-destructive">
							{error}
						</p>
					)}
					<DialogFooter>
						<Button
							variant="outline"
							type="button"
							onClick={close}
							disabled={saving}
						>
							Cancel
						</Button>
						<Button
							type="submit"
							disabled={saving || !name || name === target.name}
						>
							{saving ? "Saving…" : "Rename"}
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}
