import { Copy } from "lucide-react";
import { memo, type ReactNode, useState } from "react";
import { CommentMarkdown } from "renderer/components/CommentMarkdown/CommentMarkdown";

export function MessageTime({ at }: { at: number }) {
	const date = new Date(at);
	return (
		<time className="conversation-clock" dateTime={date.toISOString()}>
			{date.toLocaleTimeString(undefined, {
				hour: "numeric",
				minute: "2-digit",
			})}
		</time>
	);
}

/** The native conversation bubble and Markdown are shared by both agents. */
export const ConversationMessage = memo(function ConversationMessage({
	id,
	user,
	text,
	attachments,
	commentary = false,
	at,
}: {
	id: string;
	user?: boolean;
	text: string;
	attachments?: ReactNode;
	commentary?: boolean;
	at?: number;
}) {
	const [copied, setCopied] = useState(false);
	return (
		<div
			data-prompt-id={user ? id : undefined}
			data-message-clock={at === undefined ? undefined : true}
			className={
				user
					? "codex-user-message"
					: `codex-assistant-message ${commentary ? "codex-commentary" : ""}`
			}
		>
			{at !== undefined && <MessageTime at={at} />}
			{attachments}
			{user ? <p>{text}</p> : <CommentMarkdown body={text} sessionImages />}
			{!user && !commentary && (
				<button
					type="button"
					className="codex-copy"
					aria-label="Copy response"
					onClick={() => {
						void navigator.clipboard
							.writeText(text)
							.then(() => setCopied(true))
							.catch(() => setCopied(false));
					}}
				>
					<Copy size={14} />
					{copied ? "Copied" : ""}
				</button>
			)}
		</div>
	);
});
