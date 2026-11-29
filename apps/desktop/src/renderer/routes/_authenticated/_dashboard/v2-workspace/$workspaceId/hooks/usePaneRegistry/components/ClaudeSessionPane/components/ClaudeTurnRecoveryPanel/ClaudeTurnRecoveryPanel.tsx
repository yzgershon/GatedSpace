import { Popover, PopoverContent, PopoverTrigger } from "@superset/ui/popover";
import { ArrowRight, CircleAlert, Pause, Unplug } from "lucide-react";
import { useState } from "react";
import { AgentSetup } from "renderer/components/AgentSetup/AgentSetup";
import type { ClaudeAccount } from "renderer/components/ClaudeAccountSwap";
import { AccountSwapDialog } from "renderer/components/ClaudeAccountSwap/AccountSwapDialog";
import { MessageTime } from "renderer/components/SessionConversation/ConversationMessage";
import type { ClaudeTurnRecovery } from "shared/claude-session/timeline";
import { ResumeWithAccount } from "../../ResumeWithAccount";

const titles = {
	interrupted: "Response stopped",
	failed: "Claude couldn’t finish this turn",
	disconnected: "Claude disconnected",
	install: "Claude Code is missing",
	"sign-in": "Claude needs you to sign in",
};
const action =
	"inline-flex min-h-8 items-center justify-center gap-1.5 rounded-md border border-border px-2.5 text-xs font-medium hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50";

export function ClaudeTurnRecoveryPanel({
	recovery,
	onContinue,
	onReconnect,
	onSwapAccount,
	pinnedAccountId,
	accountConfigDir,
}: {
	recovery: ClaudeTurnRecovery;
	onContinue?: () => Promise<void>;
	onReconnect?: () => void;
	onSwapAccount?: (account: ClaudeAccount) => void;
	pinnedAccountId?: string | null;
	accountConfigDir?: string | null;
}) {
	const [open, setOpen] = useState(false);
	const [accounts, setAccounts] = useState(false);
	const [pending, setPending] = useState(false);
	const [error, setError] = useState("");
	const stopped = recovery.kind === "interrupted";
	const Icon = stopped
		? Pause
		: recovery.kind === "disconnected"
			? Unplug
			: CircleAlert;
	const resume = async () => {
		if (!onContinue || pending) return;
		setPending(true);
		setError("");
		try {
			await onContinue();
			setOpen(false);
		} catch (cause) {
			setError(
				cause instanceof Error
					? cause.message
					: "Could not continue this conversation.",
			);
			setOpen(false);
		} finally {
			setPending(false);
		}
	};
	return (
		<section
			aria-label="Claude session recovery"
			className="mx-3 my-1.5 shrink-0 rounded-xl border border-border bg-card/60 px-3 py-2 text-xs"
		>
			<div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
				<output className="flex min-w-0 items-center gap-2">
					<Icon
						size={14}
						aria-hidden
						className={
							stopped
								? "shrink-0 text-muted-foreground"
								: "shrink-0 text-destructive"
						}
					/>
					<span className="font-medium">{titles[recovery.kind]}</span>
					{recovery.at !== undefined && <MessageTime at={recovery.at} />}
				</output>
				<div className="flex flex-wrap items-center gap-1.5">
					{recovery.kind === "install" ? (
						<AgentSetup
							agent="claude"
							compact
							compactLabel="Install Claude Code"
							onReady={onReconnect}
						/>
					) : (
						<>
							{recovery.kind === "sign-in" && (
								<button
									type="button"
									className={action}
									onClick={() => setAccounts(true)}
								>
									Manage accounts
								</button>
							)}
							{onContinue ? (
								<Popover modal={false} open={open} onOpenChange={setOpen}>
									<PopoverTrigger asChild>
										<button type="button" className={action} disabled={pending}>
											Continue session <ArrowRight size={13} aria-hidden />
										</button>
									</PopoverTrigger>
									<PopoverContent
										side="top"
										align="end"
										className="w-72 max-w-[calc(100vw-2rem)] space-y-3 rounded-xl p-4 text-xs"
									>
										<p className="text-sm font-semibold">
											Continue this conversation?
										</p>
										<p className="leading-relaxed text-muted-foreground">
											Claude will receive a message to pick up the unfinished
											work using this conversation, account, and settings.
										</p>
										<div className="flex justify-end gap-2">
											<button
												type="button"
												className={action}
												onClick={() => setOpen(false)}
											>
												Cancel
											</button>
											<button
												type="button"
												className={
													action +
													" bg-primary text-primary-foreground hover:bg-primary/90"
												}
												disabled={pending}
												onClick={() => void resume()}
											>
												{pending ? "Continuing…" : "Continue now"}
											</button>
										</div>
									</PopoverContent>
								</Popover>
							) : (
								onReconnect && (
									<button
										type="button"
										className={action}
										onClick={onReconnect}
									>
										Retry connection
									</button>
								)
							)}
							{!stopped && onSwapAccount && (
								<ResumeWithAccount
									pinnedAccountId={pinnedAccountId}
									runningConfigDir={accountConfigDir}
									onPick={onSwapAccount}
								/>
							)}
						</>
					)}
				</div>
			</div>
			{recovery.detail && (
				<details className="mt-1.5 text-muted-foreground">
					<summary className="w-fit cursor-pointer rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
						Error details
					</summary>
					<p className="mt-1.5 max-h-28 overflow-y-auto whitespace-pre-wrap break-words select-text cursor-text">
						{recovery.detail}
					</p>
				</details>
			)}
			{error && (
				<p
					role="alert"
					className="mt-2 break-words select-text cursor-text text-destructive"
				>
					{error}
				</p>
			)}
			{accounts && (
				<AccountSwapDialog
					initialProvider="claude"
					onClose={() => setAccounts(false)}
				/>
			)}
		</section>
	);
}
