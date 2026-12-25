import { Button } from "@superset/ui/button";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { LuFolderOpen, LuFolderPlus, LuMonitor } from "react-icons/lu";
import { AgentSetup } from "renderer/components/AgentSetup/AgentSetup";
import { MacGitHint } from "renderer/components/MacGitHint";
import { PLATFORM } from "renderer/hotkeys/registry";
import { useDeviceLinks } from "renderer/lib/linked-devices/store";
import { useFolderFirstImport } from "renderer/routes/_authenticated/_dashboard/components/AddRepositoryModals/hooks/useFolderFirstImport/useFolderFirstImport";
import { useHostWorkspaces } from "renderer/routes/_authenticated/providers/HostWorkspacesProvider";
import { useOpenNewProjectModal } from "renderer/stores/add-repository-modal";

export function PublicSetup() {
	const [error, setError] = useState<string | null>(null);
	const [opening, setOpening] = useState(false);
	const folder = useFolderFirstImport({ onError: setError });
	const newProject = useOpenNewProjectModal();
	const { linkHint } = useHostWorkspaces();
	const desktop = useDeviceLinks((s) => s.desktop?.name);
	const device = PLATFORM === "mac" ? "Mac" : "PC";
	return (
		<div className="h-full overflow-y-auto p-6 sm:p-10">
			<div className="mx-auto max-w-xl space-y-8 py-6">
				<div className="space-y-2 break-words" aria-live="polite">
					<p className="flex items-center gap-2 text-xs font-medium uppercase tracking-wider text-primary">
						{desktop && <LuMonitor className="size-4 shrink-0" />}
						{linkHint?.label ?? `On this ${device}`}
					</p>
					<h1 className="text-2xl font-semibold tracking-tight">
						{linkHint?.title ?? "Your space to build"}
					</h1>
					<p className="select-text cursor-text text-sm leading-relaxed text-muted-foreground">
						{linkHint?.body ??
							"GatedSpace is ready. Projects and sessions stay on this computer. No GatedSpace account or GitHub sign-in is needed."}
					</p>
					{linkHint?.browse && (
						<Button asChild className="mt-2">
							<Link to="/v2-workspaces">Browse workspaces</Link>
						</Button>
					)}
				</div>
				<section className="space-y-3" aria-label="Connect your agents">
					<h2 className="font-medium">
						{desktop ? `Agents on this ${device}` : "Connect your agents"}
					</h2>
					<p className="text-sm text-muted-foreground">
						{desktop
							? `Desktop sessions use the accounts on ${desktop}. Sign in here only for local sessions.`
							: "Install the agent and sign in on the computer where it runs. GatedSpace Sync and GitHub use separate accounts."}
					</p>
					<AgentSetup agent="codex" />
					<AgentSetup agent="claude" />
				</section>
				<section className="space-y-3">
					<h2 className="font-medium">
						{desktop
							? `Start a local project on this ${device}`
							: "Start with a folder"}
					</h2>
					<p className="text-sm text-muted-foreground">
						Open any project folder or create a new one. GatedSpace prepares
						local Git history when needed. It never uploads or commits your
						existing files during setup.
					</p>
					<MacGitHint />
					<div className="flex flex-wrap gap-2">
						<Button
							variant={desktop ? "outline" : "default"}
							disabled={opening}
							onClick={async () => {
								setOpening(true);
								setError(null);
								try {
									await folder.start();
								} finally {
									setOpening(false);
								}
							}}
						>
							<LuFolderOpen className="mr-2 size-4" />
							{opening ? "Opening…" : "Open folder"}
						</Button>
						<Button variant="outline" onClick={() => void newProject()}>
							<LuFolderPlus className="mr-2 size-4" />
							New project
						</Button>
					</div>
				</section>
				{error && (
					<p
						role="alert"
						className="select-text cursor-text text-sm text-destructive"
					>
						{error}
					</p>
				)}
			</div>
		</div>
	);
}
