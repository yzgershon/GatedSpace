import { useState } from "react";
import { electronTrpcClient } from "renderer/lib/trpc-client";
import type { GeminiPermissionRequest } from "shared/gemini-session";

/** Gemini's own question, with exactly the options it offered. Nothing is chosen for the user. */
export function GeminiPermissionCard({
	sessionKey,
	request,
}: {
	sessionKey: string;
	request: GeminiPermissionRequest;
}) {
	const [busy, setBusy] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const answer = async (optionId: string) => {
		setBusy(optionId);
		setError(null);
		try {
			await electronTrpcClient.geminiSession.respondPermission.mutate({
				key: sessionKey,
				requestId: request.id,
				optionId,
			});
		} catch (e) {
			setError(e instanceof Error ? e.message : "Could not send your answer.");
		} finally {
			setBusy(null);
		}
	};
	return (
		<section
			aria-label="Permission request"
			className="rounded-xl border border-border bg-card p-4 text-sm"
		>
			<p className="font-medium text-foreground">
				Gemini needs your permission
			</p>
			<p className="mt-1 break-words text-foreground/90 select-text cursor-text">
				{request.title}
			</p>
			{request.detail && (
				<p className="mt-1 max-h-32 overflow-auto whitespace-pre-wrap break-words text-xs text-muted-foreground select-text cursor-text">
					{request.detail}
				</p>
			)}
			<div className="mt-4 flex flex-wrap justify-end gap-2">
				{request.options.map((option) => {
					const allowOnce = option.kind === "allow_once";
					return (
						<button
							key={option.optionId}
							type="button"
							disabled={busy !== null}
							onClick={() => void answer(option.optionId)}
							className={
								allowOnce
									? "rounded-lg bg-primary px-3 py-1.5 text-primary-foreground hover:opacity-90 disabled:opacity-50"
									: "rounded-lg border border-border px-3 py-1.5 hover:bg-accent disabled:opacity-50"
							}
						>
							{busy === option.optionId ? "Sending…" : option.name}
						</button>
					);
				})}
			</div>
			{error && (
				<p
					role="alert"
					className="mt-2 select-text cursor-text text-sm text-destructive"
				>
					{error}
				</p>
			)}
		</section>
	);
}
