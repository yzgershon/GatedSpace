import {
	FileText,
	Globe,
	Image,
	ListChecks,
	Pencil,
	Search,
	SquareTerminal,
	Wrench,
} from "lucide-react";
import { ActivityDisclosure } from "renderer/components/SessionConversation/ActivityDisclosure";
import type { CodexItem } from "shared/codex-session/types";
import {
	activityKind,
	activityLabel,
	diffStats,
	formatDuration,
} from "../../activity";
import { ActivityDetails } from "../ActivityDetails/ActivityDetails";
import { LinkedItem } from "../LinkedItem/LinkedItem";

export const activityIcons = {
	commandExecution: SquareTerminal,
	fileChange: Pencil,
	read: FileText,
	search: Search,
	webSearch: Globe,
	browser: Globe,
	imageView: Image,
	reasoning: ListChecks,
	plan: ListChecks,
};

export function ActivityRow({
	item,
	sessionKey,
	activeTurn,
}: {
	item: CodexItem;
	sessionKey?: string;
	activeTurn: boolean;
}) {
	const running = activeTurn && item.status === "inProgress";
	const failed =
		item.status === "failed" ||
		item.status === "declined" ||
		(item.exitCode !== undefined && item.exitCode !== 0);
	const kind = activityKind(item);
	const Icon = activityIcons[kind as keyof typeof activityIcons] ?? Wrench;
	const stats = diffStats(item.changes);
	const duration =
		item.durationMs ??
		(item.startedAt !== undefined && item.completedAt !== undefined
			? item.completedAt - item.startedAt
			: undefined);
	const label = activityLabel(item, running);
	return (
		<ActivityDisclosure
			icon={Icon}
			label={label}
			running={running}
			failed={
				failed
					? item.status === "declined"
						? "Declined"
						: "Failed"
					: undefined
			}
			meta={
				<>
					{" "}
					{(stats.added > 0 || stats.removed > 0) && (
						<span className="codex-diff-stats">
							<b>+{stats.added}</b>
							<em>−{stats.removed}</em>
						</span>
					)}
					{duration !== undefined && (
						<span className="codex-action-time">
							{formatDuration(duration)}
						</span>
					)}
				</>
			}
		>
			{item.linkedDetails && sessionKey ? (
				<LinkedItem
					sessionKey={sessionKey}
					threadId={item.linkedDetails.threadId}
					itemId={item.id}
					turnId={item.turnId}
				>
					{(full) => <ActivityDetails item={full} running={running} />}
				</LinkedItem>
			) : (
				<ActivityDetails item={item} running={running} />
			)}
		</ActivityDisclosure>
	);
}
