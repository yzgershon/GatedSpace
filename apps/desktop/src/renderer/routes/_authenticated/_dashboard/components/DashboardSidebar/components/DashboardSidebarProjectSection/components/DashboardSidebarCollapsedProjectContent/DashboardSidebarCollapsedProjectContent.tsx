import { Tooltip, TooltipContent, TooltipTrigger } from "@superset/ui/tooltip";
import { cn } from "@superset/ui/utils";
import { AnimatePresence, motion } from "framer-motion";
import { Monitor, MonitorOff } from "lucide-react";
import { type ComponentPropsWithoutRef, forwardRef } from "react";
import { ProjectThumbnail } from "renderer/routes/_authenticated/components/ProjectThumbnail";
import type { DashboardSidebarWorkspace } from "../../../../types";
import { DashboardSidebarWorkspaceItem } from "../../../DashboardSidebarWorkspaceItem";

interface DashboardSidebarCollapsedProjectContentProps
	extends ComponentPropsWithoutRef<"div"> {
	computer?: string;
	offline?: boolean;
	projectName: string;
	iconUrl: string | null;
	isCollapsed: boolean;
	totalWorkspaceCount: number;
	workspaces: DashboardSidebarWorkspace[];
	workspaceShortcutLabels: Map<string, string>;
	onWorkspaceHover: (workspaceId: string) => void | Promise<void>;
	onToggleCollapse: () => void;
}

export const DashboardSidebarCollapsedProjectContent = forwardRef<
	HTMLDivElement,
	DashboardSidebarCollapsedProjectContentProps
>(
	(
		{
			computer,
			offline,
			projectName,
			iconUrl,
			isCollapsed,
			totalWorkspaceCount,
			workspaces,
			workspaceShortcutLabels,
			onWorkspaceHover,
			onToggleCollapse,
			className,
			...props
		},
		ref,
	) => {
		return (
			<div
				ref={ref}
				className={cn("flex flex-col items-center py-2", className)}
				{...props}
			>
				<Tooltip delayDuration={300}>
					<TooltipTrigger asChild>
						<button
							type="button"
							aria-label={
								computer
									? [projectName, computer, offline ? "Offline" : null]
											.filter(Boolean)
											.join(" · ")
									: projectName
							}
							onClick={onToggleCollapse}
							className={cn(
								"flex items-center justify-center size-8 rounded-md",
								"hover:bg-muted/50 transition-colors",
							)}
						>
							{computer ? (
								offline ? (
									<MonitorOff className="desktop-mark size-4" />
								) : (
									<Monitor className="desktop-mark size-4" />
								)
							) : (
								<ProjectThumbnail projectName={projectName} iconUrl={iconUrl} />
							)}
						</button>
					</TooltipTrigger>
					<TooltipContent side="right" className="flex flex-col gap-0.5">
						<span className="font-medium">
							{projectName}
							{computer && ` · ${computer}`}
						</span>
						<span className="text-xs text-muted-foreground">
							{totalWorkspaceCount} workspace
							{totalWorkspaceCount !== 1 ? "s" : ""}
						</span>
					</TooltipContent>
				</Tooltip>

				<AnimatePresence initial={false}>
					{!isCollapsed && (
						<motion.div
							initial={{ height: 0, opacity: 0 }}
							animate={{ height: "auto", opacity: 1 }}
							exit={{ height: 0, opacity: 0 }}
							transition={{ duration: 0.15, ease: "easeOut" }}
							className="overflow-hidden w-full"
						>
							<div className="flex w-full flex-col pt-1">
								{workspaces.map((workspace) => (
									<DashboardSidebarWorkspaceItem
										key={workspace.id}
										workspace={workspace}
										onHoverCardOpen={() => onWorkspaceHover(workspace.id)}
										shortcutLabel={workspaceShortcutLabels.get(workspace.id)}
										isCollapsed
									/>
								))}
							</div>
						</motion.div>
					)}
				</AnimatePresence>
			</div>
		);
	},
);
