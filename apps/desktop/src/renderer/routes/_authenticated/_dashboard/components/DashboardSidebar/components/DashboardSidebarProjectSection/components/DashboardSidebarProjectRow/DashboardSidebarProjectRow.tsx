import { Tooltip, TooltipContent, TooltipTrigger } from "@superset/ui/tooltip";
import { cn } from "@superset/ui/utils";
import { Monitor, MonitorOff } from "lucide-react";
import { type ComponentPropsWithoutRef, forwardRef } from "react";
import { HiChevronRight, HiMiniPlus } from "react-icons/hi2";
import { RenameInput } from "renderer/components/WorkspaceSidebar/RenameInput";
import { ProjectThumbnail } from "renderer/routes/_authenticated/components/ProjectThumbnail";

interface DashboardSidebarProjectRowProps
	extends ComponentPropsWithoutRef<"div"> {
	computer?: string;
	offline?: boolean;
	projectName: string;
	iconUrl: string | null;
	totalWorkspaceCount: number;
	isCollapsed: boolean;
	isRenaming: boolean;
	renameValue: string;
	onRenameValueChange: (value: string) => void;
	onSubmitRename: () => void;
	onCancelRename: () => void;
	onStartRename: () => void;
	onToggleCollapse: () => void;
	onNewWorkspace: () => void;
}

export const DashboardSidebarProjectRow = forwardRef<
	HTMLDivElement,
	DashboardSidebarProjectRowProps
>(
	(
		{
			computer,
			offline,
			projectName,
			iconUrl,
			totalWorkspaceCount,
			isCollapsed,
			isRenaming,
			renameValue,
			onRenameValueChange,
			onSubmitRename,
			onCancelRename,
			onStartRename,
			onToggleCollapse,
			onNewWorkspace,
			onKeyDown: dragKeyDown,
			className,
			...props
		},
		ref,
	) => {
		return (
			// biome-ignore lint/a11y/noStaticElementInteractions: The header acts as a single toggle target in view mode while preserving nested inline controls.
			<div
				ref={ref}
				data-project-row
				title={
					computer
						? [projectName, computer, offline ? "Offline" : null]
								.filter(Boolean)
								.join(" · ")
						: undefined
				}
				role={isRenaming ? undefined : "button"}
				tabIndex={isRenaming ? undefined : 0}
				onClick={isRenaming ? undefined : onToggleCollapse}
				onDoubleClick={isRenaming ? undefined : onStartRename}
				onKeyDown={
					isRenaming
						? undefined
						: (event) => {
								if (event.target !== event.currentTarget) return;
								if (event.key === "F2") {
									event.preventDefault();
									onStartRename();
									return;
								}
								dragKeyDown?.(event);
								if (event.defaultPrevented) return;
								if (event.key === "Enter" || event.key === " ") {
									event.preventDefault();
									onToggleCollapse();
								}
							}
				}
				className={cn(
					"group flex min-h-9 w-full items-center pl-3 pr-2 py-1 text-sm font-medium",
					"hover:bg-muted/50 transition-colors",
					className,
				)}
				{...props}
			>
				<div className="flex min-w-0 flex-1 items-center gap-2 py-0.5">
					<div className="flex size-5 shrink-0 items-center justify-center">
						{computer ? (
							offline ? (
								<MonitorOff
									size={15}
									className="desktop-mark group-hover:hidden"
								/>
							) : (
								<Monitor
									size={15}
									className="desktop-mark group-hover:hidden"
								/>
							)
						) : (
							<ProjectThumbnail
								projectName={projectName}
								iconUrl={iconUrl}
								className="size-4 group-hover:hidden"
							/>
						)}
						<HiChevronRight
							className={cn(
								"hidden size-4 text-muted-foreground transition-transform group-hover:block",
								!isCollapsed && "rotate-90",
							)}
						/>
					</div>
					{isRenaming ? (
						<RenameInput
							value={renameValue}
							onChange={onRenameValueChange}
							onSubmit={onSubmitRename}
							onCancel={onCancelRename}
							className="-ml-1 h-6 min-w-0 flex-1 bg-transparent border-none px-1 py-0 text-sm font-medium outline-none"
						/>
					) : (
						<>
							<span className="truncate">{projectName}</span>
							{computer && (
								<span className="desktop-badge">
									{computer}
									{offline && <span className="sr-only"> offline</span>}
								</span>
							)}
						</>
					)}
				</div>

				{!isRenaming && (
					<div className="ml-1 flex size-6 shrink-0 items-center justify-center">
						<Tooltip delayDuration={500}>
							<TooltipTrigger asChild>
								<button
									type="button"
									onClick={(event) => {
										event.stopPropagation();
										onNewWorkspace();
									}}
									onKeyDown={(event) => event.stopPropagation()}
									onContextMenu={(event) => event.stopPropagation()}
									aria-label={
										computer
											? `Desktop sessions on ${computer}`
											: "New workspace"
									}
									className="hidden size-full items-center justify-center rounded transition-colors hover:bg-muted group-hover:flex group-has-[:focus]:flex focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
								>
									<HiMiniPlus className="size-4 text-muted-foreground" />
								</button>
							</TooltipTrigger>
							<TooltipContent side="bottom" sideOffset={4}>
								{computer ? "Desktop sessions" : "New workspace"}
							</TooltipContent>
						</Tooltip>
						<span className="text-[10px] font-normal tabular-nums text-muted-foreground group-hover:hidden group-has-[:focus]:hidden">
							{totalWorkspaceCount}
						</span>
					</div>
				)}
			</div>
		);
	},
);
