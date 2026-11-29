import {
	ArrowLeft,
	ArrowRight,
	ChevronDown,
	Clock3,
	Folder,
	GitBranch,
	LoaderCircle,
	MoonStar,
	Plus,
	Users,
	X,
} from "lucide-react";
import { type FormEvent, useId, useRef, useState } from "react";
import type { StartAutopilotInput } from "../../../../../shared/autopilot";
import type { EnsembleProps } from "../../types";
import { AgentIdentity } from "../AgentIdentity/AgentIdentity";

type Provider = StartAutopilotInput["coordinator"];

function ProviderField({
	label,
	value,
	onChange,
	onRemove,
}: {
	label: string;
	value: Provider;
	onChange: (provider: Provider) => void;
	onRemove?: () => void;
}) {
	const id = useId();
	return (
		<div className="ap-role">
			<label htmlFor={id}>{label}</label>
			<span className="ap-picker ap-provider">
				<span aria-hidden="true">
					<AgentIdentity provider={value} size={17} />
				</span>
				<select
					id={id}
					value={value}
					onChange={(e) => onChange(e.target.value as Provider)}
				>
					<option value="claude">Claude</option>
					<option value="codex">Codex</option>
				</select>
				<ChevronDown size={14} aria-hidden="true" />
			</span>
			{onRemove && (
				<button
					type="button"
					aria-label={`Remove ${label.toLowerCase()}`}
					onClick={onRemove}
				>
					<X size={14} />
				</button>
			)}
		</div>
	);
}

export function AutopilotSetup({
	workspaces,
	start,
	onStarted,
	onBack,
}: {
	workspaces: EnsembleProps["workspaces"];
	start: (input: StartAutopilotInput) => Promise<string>;
	onStarted: (id: string) => void;
	onBack: () => void;
}) {
	const [workspace, setWorkspace] = useState("");
	const workspaceId =
		workspace || (workspaces.length === 1 ? workspaces[0].id : "");
	const [goal, setGoal] = useState("");
	const [hours, setHours] = useState(8);
	const [maxFixes, setMaxFixes] = useState(3);
	const [coordinator, setCoordinator] = useState<Provider>("claude");
	const [workers, setWorkers] = useState<{ id: number; provider: Provider }[]>([
		{ id: 1, provider: "codex" },
	]);
	const nextWorker = useRef(2);
	const [pending, setPending] = useState(false);
	const [error, setError] = useState("");
	const submitting = useRef(false);
	const previousRequest = useRef<{ settings: string; id: string } | null>(null);
	const ready =
		workspaces.some((w) => w.id === workspaceId) && goal.trim().length >= 5;
	async function submit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		if (submitting.current || !ready) return;
		submitting.current = true;
		setPending(true);
		setError("");
		try {
			const input = {
				workspaceId,
				goal: goal.trim(),
				coordinator,
				workers: workers.map((w) => w.provider),
				hours,
				maxFixes,
			};
			const settings = JSON.stringify(input);
			if (previousRequest.current?.settings !== settings)
				previousRequest.current = { settings, id: crypto.randomUUID() };
			onStarted(
				await start({ ...input, requestId: previousRequest.current.id }),
			);
		} catch (e) {
			setError(e instanceof Error ? e.message : "The run could not start.");
		} finally {
			submitting.current = false;
			setPending(false);
		}
	}
	return (
		<form
			className="ap-setup"
			aria-label="Set up Overnight Mode"
			onSubmit={submit}
		>
			<header className="ap-title">
				<div className="ap-heading">
					<span className="ap-mark">
						<MoonStar size={22} aria-hidden="true" />
					</span>
					<div>
						<h1>Overnight Mode</h1>
						<p>Choose a goal. A second agent checks each fix.</p>
					</div>
				</div>
				<button
					type="button"
					className="ap-back"
					onClick={onBack}
					disabled={pending}
					aria-label="Back to Flock"
				>
					<ArrowLeft size={14} /> Flock
				</button>
			</header>
			<fieldset disabled={pending} className="ap-form-body">
				<div className="ap-mission">
					<label>
						Workspace
						<span className="ap-picker ap-workspace-picker">
							<Folder size={16} aria-hidden="true" />
							<select
								required
								value={workspaceId}
								onChange={(e) => setWorkspace(e.target.value)}
							>
								<option value="">
									{workspaces.length
										? "Choose a Git workspace"
										: "Open a Git workspace to get started"}
								</option>
								{workspaces.map((w) => (
									<option key={w.id} value={w.id}>
										{w.project} / {w.name}
									</option>
								))}
							</select>
							<ChevronDown size={14} aria-hidden="true" />
						</span>
					</label>
					<label>
						Maintenance goal
						<textarea
							required
							minLength={5}
							maxLength={4000}
							value={goal}
							onChange={(e) => setGoal(e.target.value)}
							rows={3}
							placeholder="What should the team investigate or fix?"
						/>
					</label>
				</div>
				<div className="ap-configuration">
					<section className="ap-section">
						<h2>
							<Users size={16} aria-hidden="true" /> Team
						</h2>
						<ProviderField
							label="Coordinator"
							value={coordinator}
							onChange={setCoordinator}
						/>
						{workers.map((worker, i) => (
							<ProviderField
								key={worker.id}
								label={`Worker ${i + 1}`}
								value={worker.provider}
								onChange={(provider) =>
									setWorkers(
										workers.map((w) =>
											w.id === worker.id ? { ...w, provider } : w,
										),
									)
								}
								onRemove={
									workers.length > 1
										? () =>
												setWorkers(workers.filter((w) => w.id !== worker.id))
										: undefined
								}
							/>
						))}
						{workers.length < 3 && (
							<button
								className="ap-add"
								type="button"
								onClick={() =>
									setWorkers([
										...workers,
										{ id: nextWorker.current++, provider: "codex" },
									])
								}
							>
								<Plus size={14} /> Add worker
							</button>
						)}
					</section>
					<section className="ap-section">
						<h2>
							<Clock3 size={16} aria-hidden="true" /> Run limits
						</h2>
						<label className="ap-limit">
							Time limit
							<span className="ap-picker">
								<select
									value={hours}
									onChange={(e) => setHours(Number(e.target.value))}
								>
									{[1, 2, 4, 6, 8, 12].map((n) => (
										<option key={n} value={n}>
											{n} {n === 1 ? "hour" : "hours"}
										</option>
									))}
								</select>
								<ChevronDown size={14} aria-hidden="true" />
							</span>
						</label>
						<label className="ap-limit">
							Reviewed fixes
							<span className="ap-picker">
								<select
									value={maxFixes}
									onChange={(e) => setMaxFixes(Number(e.target.value))}
								>
									{[1, 2, 3, 4, 5, 6, 7, 8].map((n) => (
										<option key={n} value={n}>
											{n}
										</option>
									))}
								</select>
								<ChevronDown size={14} aria-hidden="true" />
							</span>
						</label>
						<p className="ap-hint">
							The run stops at whichever limit comes first.
						</p>
					</section>
				</div>
			</fieldset>
			<footer className="ap-launch">
				{error && (
					<p className="ap-error select-text cursor-text" role="alert">
						{error}
					</p>
				)}
				<div className="ap-launch-row">
					<div className="ap-branch-note">
						<GitBranch size={16} aria-hidden="true" />
						<p>
							Changes stay on a separate branch. Keep GatedSpace open and your
							computer awake to resume after usage resets.
						</p>
					</div>
					<button
						className="en-primary"
						disabled={pending || !ready}
						type="submit"
					>
						{pending ? (
							<>
								<LoaderCircle className="ap-spinner" size={15} /> Starting…
							</>
						) : (
							<>
								Start Overnight Mode <ArrowRight size={15} />
							</>
						)}
					</button>
				</div>
			</footer>
		</form>
	);
}
