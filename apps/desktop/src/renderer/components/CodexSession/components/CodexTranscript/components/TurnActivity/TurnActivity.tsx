import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { useId, useLayoutEffect, useState } from "react";
import { ActivityGroup } from "renderer/components/SessionConversation/ActivityGroup";
import { groupTranscriptActivity } from "renderer/components/SessionConversation/activity-groups";
import type { CodexItem, CodexTurn } from "shared/codex-session/types";
import {
	activeWorkLabel,
	codexActivityType,
	type TranscriptTurn,
} from "../../activity";
import { ActivityRow } from "../ActivityRow/ActivityRow";
import { TranscriptMessage } from "../TranscriptMessage/TranscriptMessage";
import { WorkHeading } from "../WorkHeading/WorkHeading";

function WorkBlock({
	id,
	items,
	active,
	showLive,
	timing,
	sessionKey,
}: {
	id: string;
	items: CodexItem[];
	active: boolean;
	showLive: boolean;
	timing?: CodexTurn;
	sessionKey?: string;
}) {
	const [expanded, setExpanded] = useState(false);
	useLayoutEffect(() => {
		if (active) setExpanded(false);
	}, [active]);
	const open = active ? showLive : expanded;
	const reduced = useReducedMotion();
	return (
		<div className="codex-turn-activity">
			{!active && (
				<WorkHeading
					active={false}
					waiting={false}
					label=""
					messageCount={items.length}
					timing={timing}
					open={open}
					controls={id}
					onToggle={() => setExpanded(!open)}
				/>
			)}
			<AnimatePresence initial={false}>
				{open && (
					<motion.div
						id={id}
						className="codex-reveal codex-work-body"
						initial={{ height: 0, opacity: 0 }}
						animate={{ height: "auto", opacity: 1 }}
						exit={{ height: 0, opacity: 0 }}
						transition={{
							duration: reduced ? 0 : 0.28,
							ease: [0.22, 1, 0.36, 1],
						}}
					>
						{groupTranscriptActivity(items, codexActivityType).map((entry) =>
							entry.kind === "item" ? (
								<TranscriptMessage
									item={entry.item}
									sessionKey={sessionKey}
									key={entry.item.id}
								/>
							) : (
								<ActivityGroup
									key={entry.key}
									types={entry.types}
									renderRows={() =>
										entry.items.map((item) => (
											<ActivityRow
												key={item.id}
												sessionKey={sessionKey}
												item={item}
												activeTurn={active}
											/>
										))
									}
								/>
							),
						)}
					</motion.div>
				)}
			</AnimatePresence>
		</div>
	);
}

export function TurnActivity({
	turn,
	sessionKey,
	waiting,
}: {
	turn: TranscriptTurn;
	sessionKey?: string;
	waiting: boolean;
}) {
	const id = useId();
	const [showLive, setShowLive] = useState(true);
	useLayoutEffect(() => {
		if (turn.active) setShowLive(true);
	}, [turn.active]);
	const controls: string[] = [];
	const stopped =
		turn.timing?.status === "failed" || turn.timing?.status === "interrupted";
	const lastWork = turn.blocks.findLastIndex((block) => block.kind === "work");
	return (
		<>
			{turn.blocks.map((block, index) => {
				if (block.kind === "message")
					return (
						<TranscriptMessage
							key={block.item.id}
							item={block.item}
							sessionKey={sessionKey}
						/>
					);
				const section = `${id}-work-${index}`;
				controls.push(section);
				return (
					<WorkBlock
						key={block.items[0].id}
						id={section}
						items={block.items}
						active={turn.active}
						showLive={showLive}
						timing={index === lastWork ? turn.timing : undefined}
						sessionKey={sessionKey}
					/>
				);
			})}
			{(turn.active || (stopped && !turn.work.length)) && (
				<div
					className={
						turn.active ? "codex-live-activity" : "codex-turn-activity"
					}
				>
					<WorkHeading
						active={turn.active}
						waiting={waiting}
						label={turn.active ? activeWorkLabel(turn) : ""}
						messageCount={turn.work.length}
						timing={turn.timing}
						open={showLive}
						controls={controls.join(" ")}
						onToggle={() => setShowLive(!showLive)}
					/>
				</div>
			)}
		</>
	);
}
