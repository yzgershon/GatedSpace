import { cn } from "@superset/ui/utils";
import { Check, CircleDashed, LoaderCircle, Wrench, X } from "lucide-react";
import { memo } from "react";
import { ComposerImage } from "renderer/components/SessionComposerControls/ComposerImage";
import { ConversationMessage } from "renderer/components/SessionConversation/ConversationMessage";
import type { GeminiItem } from "shared/gemini-session";

const DELIVERY = /^\[Ensemble message [^\]]+\]/;
const DELIVERY_TEXT =
	/\nMessage \([a-z]+\):\n([\s\S]*?)\n\nFinish this turn with ONE JSON/;

function ToolIcon({ status }: { status: string }) {
	if (status === "completed")
		return <Check className="size-3.5 text-success" strokeWidth={2} />;
	if (status === "failed")
		return <X className="size-3.5 text-destructive" strokeWidth={2} />;
	if (status === "in_progress")
		return (
			<LoaderCircle
				className="size-3.5 motion-safe:animate-spin text-muted-foreground"
				strokeWidth={2}
			/>
		);
	return (
		<CircleDashed className="size-3.5 text-muted-foreground" strokeWidth={2} />
	);
}

/** One transcript entry. Memoised: streaming only ever changes the last one. */
export const GeminiTimelineItem = memo(
	function GeminiTimelineItem({ item }: { item: GeminiItem }) {
		switch (item.kind) {
			case "user": {
				if (DELIVERY.test(item.text)) {
					const message = DELIVERY_TEXT.exec(item.text)?.[1];
					return (
						<div className="codex-user-message">
							<span className="text-xs text-muted-foreground">
								Flock delivery
							</span>
							{message && (
								<p className="whitespace-pre-wrap break-words select-text cursor-text">
									{message}
								</p>
							)}
							<details className="mt-1 text-xs text-muted-foreground">
								<summary className="cursor-pointer">
									Full delivered prompt
								</summary>
								<pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-words select-text cursor-text">
									{item.text}
								</pre>
							</details>
						</div>
					);
				}
				return (
					<ConversationMessage
						id={item.id}
						text={item.text}
						user
						at={item.at}
						attachments={
							item.images?.length ? (
								<div className="codex-message-images">
									{item.images.map((image, index) =>
										image.source ? (
											<ComposerImage
												key={`${item.id}-${index}`}
												name={image.name}
												source={image.source}
											/>
										) : (
											<span key={`${item.id}-${index}`}>{image.name}</span>
										),
									)}
								</div>
							) : undefined
						}
					/>
				);
			}
			case "assistant":
				return (
					<ConversationMessage id={item.id} text={item.text} at={item.at} />
				);
			case "thought":
				return (
					<details className="text-xs text-muted-foreground">
						<summary className="cursor-pointer">Thinking</summary>
						<p className="mt-1 whitespace-pre-wrap break-words select-text cursor-text">
							{item.text}
						</p>
					</details>
				);
			case "tool":
				return (
					<div className="flex items-center gap-2 text-xs text-muted-foreground">
						<Wrench className="size-3.5 shrink-0" strokeWidth={1.8} />
						<span className="min-w-0 flex-1 truncate" title={item.title}>
							{item.title}
						</span>
						<ToolIcon status={item.status} />
					</div>
				);
			case "notice":
				return (
					<p
						className={cn(
							"text-xs select-text cursor-text",
							item.tone === "error"
								? "text-destructive"
								: "text-muted-foreground",
						)}
					>
						{item.text}
					</p>
				);
		}
	},
	(a, b) => signature(a.item) === signature(b.item),
);

/** Streamed text only ever grows, so its length identifies its content. */
function signature(item: GeminiItem) {
	if (item.kind === "user")
		return `${item.id}|${item.text.length}|${item.images?.length ?? 0}`;
	return item.kind === "tool"
		? `${item.id}|${item.title}|${item.status}`
		: `${item.id}|${item.text.length}`;
}
