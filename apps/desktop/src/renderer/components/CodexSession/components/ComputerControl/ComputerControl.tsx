import { Popover, PopoverContent, PopoverTrigger } from "@superset/ui/popover";
import { Monitor, Square, X } from "lucide-react";
import { useEffect, useState } from "react";
import { PLATFORM } from "renderer/hotkeys/registry";
import { electronTrpcClient } from "renderer/lib/trpc-client";
import {
	COMPUTER_STOP_LABEL,
	type ComputerUseState,
} from "shared/computer-use";
import "./computer-control.css";

export function ComputerControl({
	paneId,
	provider = "codex",
}: {
	paneId: string;
	provider?: "codex" | "claude";
}) {
	const owner = `${provider}:${paneId}`;
	const [state, setState] = useState<ComputerUseState>({ phase: "off" });
	const [error, setError] = useState("");
	useEffect(() => {
		if (PLATFORM !== "windows") return;
		const subscription =
			electronTrpcClient.codexSession.computerStream.subscribe(undefined, {
				onData: (next) => {
					setState(next);
					setError("");
				},
				onError: (e) => setError(e.message),
			});
		return () => subscription.unsubscribe();
	}, []);
	if (PLATFORM !== "windows") return null;
	const enable = async () => {
		setError("");
		try {
			setState(
				await electronTrpcClient.codexSession.computerEnable.mutate({
					key: paneId,
					provider,
				}),
			);
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
		}
	};
	const active = ["ready", "connecting", "paused", "stopping"].includes(
		state.phase,
	);
	const mine = state.owner === owner;
	const stop = async () => {
		setError("");
		try {
			setState(await electronTrpcClient.codexSession.computerStop.mutate());
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
		}
	};
	return (
		<div className="computer-control" data-active={active}>
			{state.request?.owner === owner && !active && (
				<div className="computer-control-request" aria-live="polite">
					<span title={state.request.reason}>{state.request.reason}</span>
					<button
						type="button"
						className="computer-control-action"
						onClick={() => void enable()}
					>
						Enable computer control
					</button>
					<button
						type="button"
						aria-label="Dismiss computer control request"
						onClick={() => {
							void electronTrpcClient.codexSession.computerDismissRequest
								.mutate({ key: paneId, provider })
								.catch((e) => setError(e.message));
						}}
					>
						<X size={14} />
					</button>
					{error && (
						<span
							role="alert"
							className="select-text cursor-text computer-control-error"
						>
							{error}
						</span>
					)}
				</div>
			)}
			<Popover>
				<PopoverTrigger asChild>
					<button
						type="button"
						className="session-attach computer-control-trigger"
						aria-label="Computer control"
						title="Computer control"
						aria-pressed={active && mine}
					>
						<Monitor size={18} />
					</button>
				</PopoverTrigger>
				<PopoverContent
					side="top"
					align="start"
					className="computer-control-panel"
				>
					<strong>Computer control</strong>
					<p>
						Let this pane see your screen and use your mouse and keyboard.
						Required tools are prepared automatically.
					</p>
					<p className="computer-control-hint">
						Once enabled, this pane reconnects automatically after idle time or
						a finished task. Full Access and desktop approval are separate.
						Stop, session close, restart, sleep, or lock ends approval.
					</p>
					{(error || state.error) && (
						<p
							role="alert"
							className="select-text cursor-text computer-control-error"
						>
							{error || state.error}
						</p>
					)}
					{active ? (
						<>
							<output>
								{state.phase === "connecting"
									? (state.setupMessage ??
										"Preparing the Windows controller… First setup may take a few minutes.")
									: state.phase === "stopping"
										? "Stopping computer control…"
										: mine
											? state.phase === "paused"
												? "Approved · reconnects when needed"
												: "Enabled for this pane"
											: "Enabled in another pane"}
							</output>
							{mine && state.phase === "paused" && state.error && (
								<button
									type="button"
									className="computer-control-action"
									onClick={() => void enable()}
								>
									Retry setup
								</button>
							)}
							<button
								type="button"
								className="computer-control-action"
								onClick={() => void stop()}
								disabled={state.phase === "stopping"}
							>
								Stop computer control
							</button>
						</>
					) : (
						<button
							type="button"
							className="computer-control-action"
							onClick={() => void enable()}
						>
							Enable for this pane
						</button>
					)}
					<small>
						Stop anytime: <kbd>{COMPUTER_STOP_LABEL}</kbd>
					</small>
				</PopoverContent>
			</Popover>
			{active && (
				<output className="computer-control-live">
					<span>
						{state.phase === "connecting"
							? (state.setupMessage ?? "Connecting…")
							: state.phase === "stopping"
								? "Stopping…"
								: mine
									? state.activity
										? `Computer · ${state.activity}`
										: state.phase === "paused"
											? "Computer approved"
											: "Computer ready"
									: "Computer in use"}
					</span>
					<button
						type="button"
						aria-label="Stop computer control"
						title={`Stop computer control (${COMPUTER_STOP_LABEL})`}
						onClick={() => void stop()}
						disabled={state.phase === "stopping"}
					>
						<Square size={12} fill="currentColor" />
					</button>
				</output>
			)}
		</div>
	);
}
