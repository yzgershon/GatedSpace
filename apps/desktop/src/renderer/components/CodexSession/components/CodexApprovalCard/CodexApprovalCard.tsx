import {
	ArrowRight,
	ArrowUp,
	Check,
	ChevronLeft,
	ChevronRight,
	LoaderCircle,
	MessageCircleQuestion,
	PencilLine,
	ShieldCheck,
	X,
} from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { electronTrpcClient } from "renderer/lib/trpc-client";
import {
	type CodexApproval,
	isCodexUserQuestion,
} from "shared/codex-session/types";
import "./questions.css";

export function CodexApprovalCard({
	sessionKey,
	approval,
	replyInTranscript,
	onReply,
}: {
	sessionKey: string;
	approval: CodexApproval;
	replyInTranscript?: boolean;
	onReply?: () => void;
}) {
	const { questions } = approval;
	const isQuestion = isCodexUserQuestion(approval) && questions.length > 0;
	const paged = isQuestion && questions.length > 1;
	const [step, setStep] = useState(0);
	const [answers, setAnswers] = useState<Record<string, string>>({});
	const [other, setOther] = useState<Record<string, boolean>>({});
	const [drafts, setDrafts] = useState<Record<string, string>>({});
	const [busy, setBusy] = useState(false);
	const [sent, setSent] = useState(false);
	const sending = useRef(false);
	const card = useRef<HTMLElement>(null);
	const focusStep = useRef<number | null>(null);
	const lastAttempt = useRef({ allow: false, values: answers });
	const [error, setError] = useState("");
	const navigate = (index: number) => {
		focusStep.current = index;
		setStep(index);
	};
	useLayoutEffect(() => {
		if (focusStep.current !== step) return;
		focusStep.current = null;
		const heading = card.current?.querySelector("fieldset");
		heading?.focus({ preventScroll: true });
		heading?.scrollIntoView({ block: "nearest" });
	}, [step]);
	const answer = async (allow: boolean, values = answers) => {
		if (sending.current) return;
		lastAttempt.current = { allow, values };
		sending.current = true;
		setBusy(true);
		setError("");
		if (isQuestion) onReply?.();
		try {
			await electronTrpcClient.codexSession.answer.mutate({
				key: sessionKey,
				id: approval.id,
				allow,
				answers: values,
			});
			setSent(true);
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
			sending.current = false;
			setBusy(false);
		}
	};
	const editDraft = (id: string, value: string) => {
		setDrafts((prev) => ({ ...prev, [id]: value }));
		// Revisiting an answer must invalidate the old value until confirmed.
		if (answers[id]) setAnswers((prev) => ({ ...prev, [id]: "" }));
		setError("");
	};
	const choose = (id: string, value: string) => {
		if (!value.trim() || sending.current) return;
		const next = { ...answers, [id]: value.trim() };
		setAnswers(next);
		setError("");
		const missing = questions.findIndex((q) => !next[q.id]?.trim());
		if (missing < 0) void answer(true, next);
		else if (paged) navigate(missing);
	};
	// Preserve the form state until acknowledgment, even while the optimistic
	// reply is on screen. A rejection reopens the same page with its draft.
	if (replyInTranscript) return null;
	if (busy && isQuestion) {
		const { allow, values } = lastAttempt.current;
		const Status = sent ? (allow ? Check : X) : LoaderCircle;
		return (
			<output className="codex-question-sending">
				<Status
					size={16}
					aria-hidden
					className={sent ? "" : "motion-safe:animate-spin"}
				/>
				<span>
					{allow
						? sent
							? "Reply sent"
							: "Sending reply…"
						: sent
							? "Dismissed"
							: "Dismissing…"}
				</span>
				{allow && !questions.some((q) => q.secret) && (
					<strong>{questions.map((q) => values[q.id]).join(" · ")}</strong>
				)}
			</output>
		);
	}
	const last = !questions.some((q, i) => i !== step && !answers[q.id]?.trim());
	const Mark = isQuestion ? MessageCircleQuestion : ShieldCheck;
	return (
		<section
			className={`codex-approval ${questions.length ? "codex-question-card" : ""}`}
			data-question={isQuestion}
			ref={card}
			aria-label={approval.title}
			aria-busy={busy && !sent}
		>
			<header>
				<span className="codex-question-mark">
					<Mark size={16} strokeWidth={1.9} aria-hidden />
				</span>
				<strong>{isQuestion ? "Codex asks" : approval.title}</strong>
				{paged ? (
					<div className="codex-question-steps">
						<button
							type="button"
							disabled={step === 0}
							aria-label="Previous question"
							onClick={() => navigate(step - 1)}
						>
							<ChevronLeft size={14} />
						</button>
						<output aria-live="polite">
							{step + 1} of {questions.length}
						</output>
						<button
							type="button"
							disabled={step === questions.length - 1}
							aria-label="Next question"
							onClick={() => navigate(step + 1)}
						>
							<ChevronRight size={14} />
						</button>
					</div>
				) : (
					!isQuestion && (
						<output className="codex-question-state">
							{sent
								? "Response sent"
								: busy
									? "Sending…"
									: "Permission required"}
						</output>
					)
				)}
				{(isCodexUserQuestion(approval) || questions.length > 0) && !sent && (
					<button
						type="button"
						className="codex-question-dismiss"
						aria-label="Dismiss question"
						title="Dismiss without answering"
						disabled={busy}
						onClick={() => void answer(false)}
					>
						<X size={15} aria-hidden />
						<span>Dismiss</span>
					</button>
				)}
			</header>
			{approval.detail && <p>{approval.detail}</p>}
			{questions.map((question, questionIndex) => {
				if (paged && questionIndex !== step) return null;
				const editing = other[question.id] || !question.options.length;
				return (
					<fieldset key={question.id} disabled={busy} tabIndex={-1}>
						<legend>{question.question}</legend>
						{question.options.length > 0 && (
							<div className="codex-question-options">
								{question.options.map((option, index) => {
									const selected =
										!other[question.id] && answers[question.id] === option;
									const recommended = /\s*\(recommended\)\s*$/i.test(option);
									return (
										<button
											type="button"
											key={option}
											className="codex-question-option"
											aria-pressed={selected}
											onClick={() => {
												setOther((prev) => ({ ...prev, [question.id]: false }));
												choose(question.id, option);
											}}
										>
											<span className="codex-choice-index" aria-hidden>
												{selected ? <Check size={13} /> : index + 1}
											</span>
											<span className="codex-choice-copy">
												<span>
													{option.replace(/\s*\(recommended\)\s*$/i, "")}
												</span>
												{recommended && (
													<span className="codex-choice-recommended">
														Recommended
													</span>
												)}
												{question.descriptions?.[index] && (
													<small>{question.descriptions[index]}</small>
												)}
											</span>
											<ArrowRight
												className="codex-choice-arrow"
												size={15}
												aria-hidden
											/>
										</button>
									);
								})}
							</div>
						)}
						{question.options.length > 0 && (
							<div className="codex-question-other-row">
								<button
									type="button"
									className="codex-question-other"
									aria-expanded={Boolean(other[question.id])}
									onClick={() => {
										setOther((prev) => ({
											...prev,
											[question.id]: !prev[question.id],
										}));
										setAnswers((prev) => ({ ...prev, [question.id]: "" }));
										setError("");
									}}
								>
									<PencilLine size={14} aria-hidden />
									<span>
										Other
										<span className="codex-other-hint"> · Write your own</span>
									</span>
								</button>
								{!editing && isQuestion && (
									<span className="codex-question-hint">
										{last ? "Select to send" : "Select to continue"}
									</span>
								)}
							</div>
						)}
						{editing && (
							<form
								className="codex-question-custom"
								onSubmit={(e) => {
									e.preventDefault();
									choose(question.id, drafts[question.id] ?? "");
								}}
							>
								{question.secret ? (
									<input
										type="password"
										autoComplete="off"
										aria-label={`Your answer: ${question.question}`}
										value={drafts[question.id] ?? ""}
										onChange={(e) => editDraft(question.id, e.target.value)}
									/>
								) : (
									<textarea
										ref={(el) => {
											if (
												el &&
												other[question.id] &&
												el
													.closest("fieldset")
													?.querySelector(".codex-question-other") ===
													document.activeElement
											)
												el.focus();
										}}
										aria-label={`Your answer: ${question.question}`}
										placeholder="Write your answer"
										value={drafts[question.id] ?? ""}
										rows={2}
										maxLength={10000}
										onChange={(e) => editDraft(question.id, e.target.value)}
										onKeyDown={(e) => {
											if (
												e.key === "Enter" &&
												(e.ctrlKey || e.metaKey) &&
												!e.nativeEvent.isComposing
											) {
												e.preventDefault();
												choose(question.id, drafts[question.id] ?? "");
											}
										}}
									/>
								)}
								<button
									type="submit"
									aria-label={
										last || !paged
											? "Send custom answer"
											: "Save answer and continue"
									}
									title={
										last || !paged
											? "Send answer (Ctrl+Enter)"
											: "Continue (Ctrl+Enter)"
									}
									disabled={!drafts[question.id]?.trim() || busy}
								>
									{last || !paged ? (
										<ArrowUp size={17} />
									) : (
										<ArrowRight size={17} />
									)}
								</button>
							</form>
						)}
					</fieldset>
				);
			})}
			{error && (
				<p
					className="select-text cursor-text codex-question-error"
					role="alert"
				>
					{error}
					<button
						type="button"
						onClick={() =>
							void answer(lastAttempt.current.allow, lastAttempt.current.values)
						}
					>
						Retry sending
					</button>
				</p>
			)}
			{!approval.questions.length && (
				<div className="codex-approval-actions">
					<button
						type="button"
						disabled={busy}
						onClick={() => void answer(false)}
					>
						Decline
					</button>
					<button
						type="button"
						disabled={busy || approval.acceptDisabled}
						onClick={() => void answer(true)}
					>
						Allow once
					</button>
				</div>
			)}
		</section>
	);
}
