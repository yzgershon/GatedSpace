import type {
	DraggableAttributes,
	DraggableSyntheticListeners,
} from "@dnd-kit/core";
import { ChevronRight, Monitor, MonitorOff, Plus } from "lucide-react";
import type { ReactNode } from "react";
import "./compact-workspace.css";

export interface CompactWorkspaceProject {
	name: string;
	isCollapsed: boolean;
	onToggle: () => void;
	onNewWorkspace: () => void;
	actions: ReactNode;
	dragAttributes?: DraggableAttributes;
	dragListeners?: DraggableSyntheticListeners;
}

export function CompactWorkspaceHeader({
	project,
	branch,
	active,
	onOpen,
	computer,
	offline,
	onRename,
	onDesktopSession,
}: {
	computer?: string;
	offline?: boolean;
	onRename?: () => void;
	onDesktopSession: () => void;
	project: CompactWorkspaceProject;
	branch: string;
	active: boolean;
	onOpen: () => void;
}) {
	return (
		<div className="compact-workspace-header">
			<button
				type="button"
				className="compact-workspace-action"
				aria-label={`${project.isCollapsed ? "Expand" : "Collapse"} ${project.name} sessions`}
				aria-expanded={!project.isCollapsed}
				onClick={project.onToggle}
			>
				<ChevronRight
					size={14}
					className={!project.isCollapsed ? "rotate-90" : undefined}
				/>
			</button>
			<button
				type="button"
				className="compact-workspace-open"
				data-linked={computer ? "true" : undefined}
				{...project.dragAttributes}
				{...project.dragListeners}
				aria-disabled={false}
				aria-label={`Open ${project.name} workspace${computer ? ` on ${computer}` : ""}`}
				aria-current={active ? "page" : undefined}
				title={`${project.name} · ${branch}${computer ? ` · ${computer}` : ""}`}
				onClick={onOpen}
				onDoubleClick={onRename}
				onKeyDown={(event) => {
					if (onRename && event.key === "F2") {
						event.preventDefault();
						onRename();
						return;
					}
					project.dragListeners?.onKeyDown?.(event);
				}}
			>
				{computer &&
					(offline ? (
						<MonitorOff size={13} className="desktop-mark" aria-hidden />
					) : (
						<Monitor size={13} className="desktop-mark" aria-hidden />
					))}
				<strong>{project.name}</strong>
				<span className="compact-workspace-branch">
					{computer ? (
						<>
							<span className="desktop-mark">{computer}</span> ·{" "}
							{offline ? "Offline" : branch}
						</>
					) : (
						branch
					)}
				</span>
			</button>
			<button
				type="button"
				className="compact-workspace-action"
				aria-label={
					computer
						? `Open sessions in ${project.name} on ${computer}`
						: `New workspace in ${project.name}`
				}
				title={computer ? `Desktop sessions on ${computer}` : undefined}
				onClick={computer ? onDesktopSession : project.onNewWorkspace}
			>
				<Plus size={14} />
			</button>
			{project.actions}
		</div>
	);
}
