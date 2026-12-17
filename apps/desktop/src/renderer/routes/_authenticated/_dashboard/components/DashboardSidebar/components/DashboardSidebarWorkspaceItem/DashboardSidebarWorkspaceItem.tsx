import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { RenameBranchDialog } from "renderer/components/WorkspaceSidebar/WorkspaceListItem/components";
import { useV2WorkspaceNotificationStatus } from "renderer/hooks/host-service/useV2NotificationStatus";
import { useSkinTokens } from "renderer/hooks/useSkinTokens";
import { useDesktopSessionMenu } from "renderer/lib/linked-devices/launch";
import { requestWorkspaceRename } from "renderer/lib/linked-devices/rename-actions";
import { useOptimisticCollectionActions } from "renderer/routes/_authenticated/hooks/useOptimisticCollectionActions";
import { useDeletingWorkspaces } from "renderer/routes/_authenticated/providers/DeletingWorkspacesProvider";
import { useWorkspaceRecency } from "renderer/stores/workspace-recency";
import { useDashboardSidebarHover } from "../../providers/DashboardSidebarHoverProvider";
import type { DashboardSidebarWorkspace } from "../../types";
import {
	CompactWorkspaceHeader,
	type CompactWorkspaceProject,
} from "../CompactWorkspaceSessions/CompactWorkspaceHeader";
import { CompactWorkspaceSessions } from "../CompactWorkspaceSessions/CompactWorkspaceSessions";
import { DashboardSidebarDeleteDialog } from "../DashboardSidebarDeleteDialog";
import { DashboardSidebarCollapsedWorkspaceButton } from "./components/DashboardSidebarCollapsedWorkspaceButton";
import { DashboardSidebarExpandedWorkspaceRow } from "./components/DashboardSidebarExpandedWorkspaceRow";
import { DashboardSidebarWorkspaceContextMenu } from "./components/DashboardSidebarWorkspaceContextMenu/DashboardSidebarWorkspaceContextMenu";
import { DashboardSidebarWorkspaceDetails } from "./components/DashboardSidebarWorkspaceDetails";
import { useDashboardSidebarWorkspaceItemActions } from "./hooks/useDashboardSidebarWorkspaceItemActions";

interface DashboardSidebarWorkspaceItemProps {
	workspace: DashboardSidebarWorkspace;
	onHoverCardOpen?: () => void;
	shortcutLabel?: string;
	isCollapsed?: boolean;
	isInSection?: boolean;
	compactProject?: CompactWorkspaceProject;
}

export function DashboardSidebarWorkspaceItem({
	workspace,
	onHoverCardOpen,
	shortcutLabel,
	isCollapsed = false,
	isInSection = false,
	compactProject,
}: DashboardSidebarWorkspaceItemProps) {
	const {
		id,
		projectId,
		accentColor = null,
		hostType,
		hostIsOnline,
		linkedComputer,
		name,
		branch,
		pendingTransaction,
		pullRequest,
	} = workspace;
	const isMainWorkspace = workspace.type === "main";
	const canManageWorktree = !isMainWorkspace && !linkedComputer;
	const workspaceStatus = useV2WorkspaceNotificationStatus(id);
	const {
		cancelRename,
		handleClearStatus,
		handleClick: navigateToWorkspace,
		handleCopyPath,
		handleCopyBranchName,
		handleCreateSection,
		handleDeleted,
		handleOpenInFinder,
		handleRemoveFromSidebar,
		handleToggleUnread,
		isActive,
		isDeleteDialogOpen,
		isUnread,
		isRenaming,
		moveWorkspaceToSection,
		renameValue,
		setIsDeleteDialogOpen,
		setRenameValue,
		startRename,
		submitRename,
	} = useDashboardSidebarWorkspaceItemActions({
		workspaceId: id,
		linkedHostId: linkedComputer ? workspace.hostId : undefined,
		projectId,
		workspaceName: name,
		branch,
		isMainWorkspace,
	});

	const handleClick = () => {
		useWorkspaceRecency.getState().markOpened(id);
		navigateToWorkspace();
	};

	const rename = linkedComputer
		? () => requestWorkspaceRename(workspace, name)
		: canManageWorktree
			? startRename
			: undefined;
	const openSessions = () => {
		useDesktopSessionMenu.setState(id);
		if (!isActive) handleClick();
	};
	const { v2Workspaces: v2WorkspaceActions } = useOptimisticCollectionActions();
	const { sidebarSessions } = useSkinTokens();
	const [renameBranchTarget, setRenameBranchTarget] = useState<string | null>(
		null,
	);
	const handleAfterBranchRename = (newBranchName: string) => {
		v2WorkspaceActions.updateWorkspace(id, { branch: newBranchName });
	};
	const isPending = pendingTransaction?.type === "insert";
	// Keep the delete dialog outside the hidden wrapper below — the destroy
	// flow reopens it into an error pane on conflict/teardown-failed.
	const isDeleting = useDeletingWorkspaces().isDeleting(id);

	const {
		hoveredId: hoverHoveredId,
		requestOpen: hoverRequestOpen,
		requestClose: hoverRequestClose,
		syncIfHovered: hoverSyncIfHovered,
	} = useDashboardSidebarHover();
	const rowRef = useRef<HTMLDivElement>(null);
	const hoverEligible = !isPending;
	const hoverPayload = useMemo(
		() => ({ workspace, onEditBranchClick: setRenameBranchTarget }),
		[workspace],
	);

	const handleMouseEnter = useCallback(() => {
		if (!hoverEligible || !rowRef.current) return;
		hoverRequestOpen(id, rowRef.current, hoverPayload);
	}, [hoverEligible, hoverRequestOpen, id, hoverPayload]);
	const handleMouseLeave = useCallback(() => {
		if (!hoverEligible) return;
		hoverRequestClose(id);
	}, [hoverEligible, hoverRequestClose, id]);

	const isHovered = hoverHoveredId === id;
	useEffect(() => {
		if (isHovered && hostType === "local-device") onHoverCardOpen?.();
	}, [isHovered, hostType, onHoverCardOpen]);
	useEffect(() => {
		if (!isHovered) return;
		hoverSyncIfHovered(id, hoverPayload);
	}, [isHovered, hoverSyncIfHovered, id, hoverPayload]);

	if (isCollapsed) {
		const content = (
			// biome-ignore lint/a11y/noStaticElementInteractions: hover handlers drive a non-interactive popover, no new keyboard semantics
			<div
				ref={rowRef}
				onMouseEnter={handleMouseEnter}
				onMouseLeave={handleMouseLeave}
				className="relative flex w-full justify-center"
			>
				{(accentColor || isActive) && (
					<div
						className="absolute inset-y-0 left-0 w-0.5"
						style={{
							backgroundColor: accentColor ?? "var(--color-foreground)",
						}}
					/>
				)}
				<DashboardSidebarCollapsedWorkspaceButton
					computer={linkedComputer}
					hostType={hostType}
					workspaceType={workspace.type}
					hostIsOnline={hostIsOnline}
					isActive={isActive}
					workspaceStatus={workspaceStatus}
					onClick={handleClick}
					isCreatePending={isPending}
					pullRequestState={pullRequest?.state ?? null}
					aria-label={
						isPending
							? `Creating workspace: ${name}`
							: linkedComputer
								? `${name} on ${linkedComputer}`
								: name
					}
				/>
			</div>
		);

		return (
			<>
				<div hidden={isDeleting}>
					{isPending ? (
						content
					) : (
						<DashboardSidebarWorkspaceContextMenu
							projectId={projectId}
							isInSection={isInSection}
							isUnread={isUnread}
							hasStatus={!!workspaceStatus}
							isLocalWorkspace={!linkedComputer && hostType === "local-device"}
							isPinned={isMainWorkspace && hostType === "local-device"}
							onCreateSection={handleCreateSection}
							showDeleteHotkey={isActive}
							onMoveToSection={(targetSectionId) =>
								moveWorkspaceToSection(id, projectId, targetSectionId)
							}
							onOpenInFinder={handleOpenInFinder}
							onCopyPath={handleCopyPath}
							onCopyBranchName={handleCopyBranchName}
							onRemoveFromSidebar={handleRemoveFromSidebar}
							onRename={rename}
							onDesktopSession={linkedComputer ? openSessions : undefined}
							renameLabel={
								linkedComputer
									? isMainWorkspace
										? "Rename project"
										: "Rename workspace"
									: undefined
							}
							onDelete={
								canManageWorktree
									? () => setIsDeleteDialogOpen(true)
									: undefined
							}
							onToggleUnread={handleToggleUnread}
							onClearStatus={handleClearStatus}
						>
							{content}
						</DashboardSidebarWorkspaceContextMenu>
					)}
				</div>

				{!isPending && canManageWorktree && (
					<DashboardSidebarDeleteDialog
						workspaceId={id}
						workspaceName={name || branch}
						open={isDeleteDialogOpen}
						onOpenChange={setIsDeleteDialogOpen}
						onDeleted={handleDeleted}
					/>
				)}
				{renameBranchTarget && (
					<RenameBranchDialog
						workspaceId={id}
						currentBranchName={renameBranchTarget}
						open={renameBranchTarget !== null}
						onOpenChange={(open) => {
							if (!open) setRenameBranchTarget(null);
						}}
						onAfterRename={handleAfterBranchRename}
					/>
				)}
			</>
		);
	}

	const expandedContent = (
		// biome-ignore lint/a11y/noStaticElementInteractions: hover handlers drive a non-interactive popover, no new keyboard semantics
		<div
			ref={rowRef}
			onMouseEnter={handleMouseEnter}
			onMouseLeave={handleMouseLeave}
			// Hover/focus scope for the details strip below the row: it swaps its
			// summary cluster for the full badges while the item is hovered.
			className="group/item"
		>
			{compactProject ? (
				<CompactWorkspaceHeader
					project={compactProject}
					computer={linkedComputer}
					onDesktopSession={openSessions}
					offline={hostIsOnline === false}
					onRename={linkedComputer ? rename : undefined}
					branch={branch || name}
					active={isActive}
					onOpen={handleClick}
				/>
			) : (
				<DashboardSidebarExpandedWorkspaceRow
					workspace={workspace}
					computer={linkedComputer}
					isActive={isActive}
					isRenaming={isRenaming}
					renameValue={renameValue}
					shortcutLabel={shortcutLabel}
					workspaceStatus={workspaceStatus}
					isInSection={isInSection}
					onClick={handleClick}
					onDoubleClick={isPending ? undefined : rename}
					onRemoveFromSidebarClick={handleRemoveFromSidebar}
					onCloseWorkspaceClick={() => setIsDeleteDialogOpen(true)}
					onRenameValueChange={setRenameValue}
					onSubmitRename={submitRename}
					onCancelRename={cancelRename}
				>
					{!isPending && (
						<DashboardSidebarWorkspaceDetails
							workspaceId={id}
							isInSection={isInSection}
							onClick={handleClick}
						/>
					)}
				</DashboardSidebarExpandedWorkspaceRow>
			)}
			{/*
			 * The workspace's live sessions, nested under its row.
			 *
			 * Only the active workspace publishes its pane layout into the shared
			 * group store. Session identity is available before its transport starts.
			 */}
			{sidebarSessions &&
			isActive &&
			!isPending &&
			!compactProject?.isCollapsed ? (
				<CompactWorkspaceSessions workspaceId={id} />
			) : null}
		</div>
	);

	return (
		<>
			<div hidden={isDeleting}>
				{isPending ? (
					expandedContent
				) : (
					<DashboardSidebarWorkspaceContextMenu
						projectId={projectId}
						isInSection={isInSection}
						isUnread={isUnread}
						hasStatus={!!workspaceStatus}
						onCreateSection={handleCreateSection}
						onMoveToSection={(targetSectionId) =>
							moveWorkspaceToSection(id, projectId, targetSectionId)
						}
						isLocalWorkspace={!linkedComputer && hostType === "local-device"}
						isPinned={isMainWorkspace && hostType === "local-device"}
						onOpenInFinder={handleOpenInFinder}
						showDeleteHotkey={isActive}
						onCopyPath={handleCopyPath}
						onCopyBranchName={handleCopyBranchName}
						onRemoveFromSidebar={handleRemoveFromSidebar}
						onRename={rename}
						onDesktopSession={linkedComputer ? openSessions : undefined}
						renameLabel={
							linkedComputer
								? isMainWorkspace
									? "Rename project"
									: "Rename workspace"
								: undefined
						}
						onDelete={
							canManageWorktree ? () => setIsDeleteDialogOpen(true) : undefined
						}
						onToggleUnread={handleToggleUnread}
						onClearStatus={handleClearStatus}
					>
						{expandedContent}
					</DashboardSidebarWorkspaceContextMenu>
				)}
			</div>

			{!isPending && canManageWorktree && (
				<DashboardSidebarDeleteDialog
					workspaceId={id}
					workspaceName={name || branch}
					open={isDeleteDialogOpen}
					onOpenChange={setIsDeleteDialogOpen}
					onDeleted={handleDeleted}
				/>
			)}
			{renameBranchTarget && (
				<RenameBranchDialog
					workspaceId={id}
					currentBranchName={renameBranchTarget}
					open={renameBranchTarget !== null}
					onOpenChange={(open) => {
						if (!open) setRenameBranchTarget(null);
					}}
					onAfterRename={handleAfterBranchRename}
				/>
			)}
		</>
	);
}
