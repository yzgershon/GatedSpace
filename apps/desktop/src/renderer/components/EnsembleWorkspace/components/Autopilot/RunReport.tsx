import {
	ArrowRight,
	CheckCheck,
	ChevronDown,
	Clock3,
	FolderOpen,
	GitBranch,
	ListChecks,
	MoonStar,
} from "lucide-react";
import { useState } from "react";
import type { AutopilotRun } from "../../../../../shared/autopilot";
import type { EnsembleGroup } from "../../../../../shared/ensemble";
import type { EnsembleActions } from "../../types";

const time = (value: number) =>
	new Date(value).toLocaleString(undefined, {
		weekday: "short",
		hour: "numeric",
		minute: "2-digit",
	});
const ends = {
	"delivery-limit": "Delivery limit reached",
	"no-findings": "No further issues found",
	"fix-limit": "Fix limit reached",
	deadline: "Time limit reached",
	stopped: "Stopped by you",
};

export function RunReport({
	group,
	run,
	reviewFiles,
	openFolder,
	needsInput,
	onReadResult,
}: {
	group: EnsembleGroup;
	run: AutopilotRun;
	reviewFiles?: EnsembleActions["reviewFiles"];
	openFolder?: EnsembleActions["openReviewFolder"];
	needsInput?: string;
	onReadResult: () => void;
}) {
	const [files, setFiles] = useState<string[] | null>(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const waiting = run.recoveries.findLast((r) =>
		group.messages.some(
			(m) => m.id === r.messageId && m.status === "waiting-reset",
		),
	);
	const fixes = run.rounds.filter((r) => r.outcome === "fixed").length;
	const waitingMember =
		waiting &&
		group.members.find(
			(m) =>
				m.id === group.messages.find((msg) => msg.id === waiting.messageId)?.to,
		)?.title;
	const remaining = group.tasks.filter((t) => t.status !== "done");
	let resetInfo = "";
	if (
		waiting &&
		!waiting.attemptedAt &&
		!run.endReason &&
		group.status === "running"
	) {
		const provider = waitingMember ?? "Provider";
		if (waiting.resetAt === null) resetInfo = "Waiting for a reset time";
		else if (waiting.resetAt >= run.deadline)
			resetInfo = `${provider} resets after the deadline`;
		else resetInfo = `${provider} reset scheduled for ${time(waiting.resetAt)}`;
	}
	const finished = run.endReason ? group.result?.at : undefined;
	const timestamp = finished ?? run.deadline;
	const title = run.endReason
		? ends[run.endReason]
		: group.status === "paused"
			? "Run paused"
			: needsInput
				? `${needsInput} needs your input`
				: waiting?.attemptedAt
					? "Confirming continuation"
					: waiting
						? "Waiting for usage reset"
						: "Run in progress";
	return (
		<section className="ap-report" aria-label="Overnight Mode report">
			<header>
				<span className="ap-mark">
					<MoonStar size={19} />
				</span>
				<div>
					<h2>Overnight Mode report</h2>
					<output
						className="ap-run-state"
						data-status={
							(waiting || needsInput) && group.status === "running"
								? "waiting"
								: group.status
						}
					>
						{title}
					</output>
				</div>
				<span className="ap-count">
					<ListChecks size={15} /> {fixes} / {run.maxFixes} reviewed
				</span>
			</header>
			<div className="ap-timing">
				<Clock3 size={14} />
				<span>
					{finished ? "Finished" : "Deadline"}{" "}
					<time dateTime={new Date(timestamp).toISOString()}>
						{time(timestamp)}
					</time>
				</span>
				{resetInfo && <span className="ap-reset">{resetInfo}</span>}
			</div>
			{!run.rounds.length && (
				<p className="ap-no-reviews">
					{run.endReason
						? "This run ended before a finding was reviewed."
						: "Findings appear here after a second team member verifies them."}
				</p>
			)}
			{run.rounds.map((r) => (
				<details className="ap-round" key={r.artifactId}>
					<summary>
						<CheckCheck size={16} />
						<span>{r.title}</span>
						<ChevronDown size={14} />
					</summary>
					<p>{r.summary}</p>
					<p>
						<b>
							{group.members.find((m) => m.id === r.reviewer)?.title ??
								"Reviewer"}
						</b>{" "}
						· {r.verification}
					</p>
				</details>
			))}
			{remaining.length > 0 && (
				<details className="ap-round">
					<summary>
						<ListChecks size={15} />
						<span>
							{remaining.length} unfinished{" "}
							{remaining.length === 1 ? "task" : "tasks"}
						</span>
						<ChevronDown size={14} />
					</summary>
					<ul>
						{remaining.map((t) => (
							<li key={t.id}>
								{t.title} · {t.status}
							</li>
						))}
					</ul>
				</details>
			)}
			<div className="ap-checkout">
				<div>
					<GitBranch size={15} />
					<code title={run.worktree}>{run.branch}</code>
				</div>
				<span>
					{group.result && (
						<button type="button" onClick={onReadResult}>
							Read the result <ArrowRight size={14} />
						</button>
					)}
					{reviewFiles && (
						<button
							type="button"
							disabled={busy}
							onClick={async () => {
								setBusy(true);
								setError("");
								try {
									setFiles(await reviewFiles(group.id));
								} catch (e) {
									setError(
										e instanceof Error ? e.message : "Could not read changes.",
									);
								} finally {
									setBusy(false);
								}
							}}
						>
							{busy ? "Checking…" : files ? "Refresh changes" : "View changes"}
						</button>
					)}
					{openFolder && (
						<button
							type="button"
							title="Open review folder"
							aria-label="Open review folder"
							onClick={async () => {
								setError("");
								try {
									await openFolder(group.id);
								} catch (e) {
									setError(
										e instanceof Error ? e.message : "Could not open folder.",
									);
								}
							}}
						>
							<FolderOpen size={16} />
						</button>
					)}
				</span>
			</div>
			{files && (
				<div className="ap-files" aria-live="polite">
					<strong>
						{files.length
							? `${files.length} changed ${files.length === 1 ? "file" : "files"}`
							: "No changed files"}
					</strong>
					{files.length > 0 && (
						<ul>
							{files.map((f) => (
								<li key={f}>
									<code>{f}</code>
								</li>
							))}
						</ul>
					)}
				</div>
			)}
			{error && (
				<p className="ap-error select-text cursor-text" role="alert">
					{error}
				</p>
			)}
		</section>
	);
}
