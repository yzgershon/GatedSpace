import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { useId, useLayoutEffect, useState } from "react";
import { ActivityGroup } from "renderer/components/SessionConversation/ActivityGroup";
import { groupTranscriptActivity } from "renderer/components/SessionConversation/activity-groups";
import {
	activeWorkLabel,
	codexActivityType,
	type TranscriptTurn,
} from "../../activity";
import { ActivityRow } from "../ActivityRow/ActivityRow";
import { TranscriptMessage } from "../TranscriptMessage/TranscriptMessage";
import { WorkHeading } from "../WorkHeading/WorkHeading";

export function TurnActivity({
	turn,
	waiting,
}: {
	turn: TranscriptTurn;
	waiting: boolean;
}) {
	const [open, setOpen] = useState(turn.active);
	useLayoutEffect(() => setOpen(turn.active), [turn.active]);
	const reduced = useReducedMotion();
	const id = useId();
	const hasWork =
		turn.work.length > 0 ||
		turn.active ||
		turn.timing?.status === "failed" ||
		turn.timing?.status === "interrupted";
	const heading = (
		<WorkHeading
			active={turn.active}
			waiting={waiting}
			label={turn.active ? activeWorkLabel(turn) : ""}
			messageCount={turn.work.length}
			timing={turn.timing}
			open={open}
			controls={id}
			onToggle={() => setOpen(!open)}
		/>
	);
	return (
		<>
			{hasWork && (
				<div className="codex-turn-activity">
					{!turn.active && heading}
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
								{groupTranscriptActivity(turn.work, codexActivityType).map(
									(entry) =>
										entry.kind === "item" ? (
											<TranscriptMessage
												item={entry.item}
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
															item={item}
															activeTurn={turn.active}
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
			)}
			{turn.answers.map((item) => (
				<TranscriptMessage key={item.id} item={item} />
			))}
			{turn.active && <div className="codex-live-activity">{heading}</div>}
		</>
	);
}
