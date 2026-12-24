import {
	Check,
	ChevronDown,
	LoaderCircle,
	MessageCircleQuestion,
	X,
} from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import type { QuestionReply } from "shared/codex-session/question-reply";
import "./question-reply.css";

function ReplyRow({
	reply: { question, answer },
	pending,
}: {
	reply: QuestionReply;
	pending: boolean;
}) {
	const ref = useRef<HTMLSpanElement>(null);
	const [clipped, setClipped] = useState(false);
	const [expanded, setExpanded] = useState(false);
	useLayoutEffect(() => {
		const el = ref.current;
		if (!el || expanded) return;
		const resize = () => setClipped(el.scrollHeight > el.clientHeight + 1);
		resize();
		const observer = new ResizeObserver(resize);
		observer.observe(el);
		return () => observer.disconnect();
	}, [expanded]);
	const Status = pending ? LoaderCircle : answer ? Check : X;
	return (
		<div className="codex-reply-row">
			<div className="codex-reply-question">
				<MessageCircleQuestion size={15} aria-hidden />
				<span ref={ref} data-expanded={expanded}>
					{question}
				</span>
				{(clipped || expanded) && (
					<button
						type="button"
						aria-label={expanded ? "Collapse question" : "Show full question"}
						aria-expanded={expanded}
						onClick={() => setExpanded(!expanded)}
					>
						<ChevronDown size={15} aria-hidden />
					</button>
				)}
			</div>
			<div className="codex-reply-answer" data-dismissed={!answer}>
				<Status
					className={pending ? "motion-safe:animate-spin" : undefined}
					size={16}
					strokeWidth={2.2}
					aria-hidden
				/>
				<span>{answer || "Dismissed"}</span>
			</div>
		</div>
	);
}

export function QuestionReplyMessage({
	id,
	replies,
	pending,
}: {
	id: string;
	replies: QuestionReply[];
	pending: boolean;
}) {
	return (
		<section
			className="codex-reply"
			aria-label={replies[0].answer ? "Your reply" : "Dismissed question"}
			data-prompt-id={id}
		>
			{replies.map((reply, index) => (
				<ReplyRow
					key={`${index}:${reply.question}`}
					reply={reply}
					pending={pending}
				/>
			))}
			{pending && (
				<output>{replies[0].answer ? "Sending reply…" : "Dismissing…"}</output>
			)}
		</section>
	);
}
