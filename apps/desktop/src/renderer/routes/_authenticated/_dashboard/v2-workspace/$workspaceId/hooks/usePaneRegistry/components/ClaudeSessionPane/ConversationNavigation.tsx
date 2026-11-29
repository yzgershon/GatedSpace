import { type RefObject, useMemo } from "react";
import { PinnedUserMessage } from "renderer/components/CodexSession/components/CodexTranscript/components/TranscriptMessage/PinnedUserMessage";
import { useScrolledPrompt } from "renderer/components/CodexSession/components/CodexTranscript/useScrolledPrompt";
import {
	collectPrompts,
	PromptNavigator,
} from "renderer/components/PromptNavigator";
import type { TimelineItem } from "shared/claude-session/timeline";

export function ConversationNavigation({
	items,
	scroll,
	content,
	onNavigate,
	onEarlier,
}: {
	items: TimelineItem[];
	scroll: RefObject<HTMLElement | null>;
	content: RefObject<HTMLDivElement | null>;
	onNavigate: () => void;
	onEarlier?: () => void;
}) {
	const prompts = useMemo(() => collectPrompts(items), [items]);
	const pinned = useScrolledPrompt(scroll, content, items);
	return (
		<>
			<PromptNavigator
				prompts={prompts}
				scrollRef={scroll}
				onNavigate={onNavigate}
				onEarlier={onEarlier}
			/>
			{pinned?.kind === "user" && (
				<div className="codex-prompt-overlay">
					<PinnedUserMessage
						key={pinned.id}
						at={pinned.at}
						item={{
							id: pinned.id,
							text:
								pinned.text ||
								(pinned.attachments?.some((a) => !a.thumbnail)
									? "Image attachment"
									: ""),
							images: pinned.attachments?.flatMap((a) =>
								a.thumbnail ? [a.thumbnail] : [],
							),
						}}
					/>
				</div>
			)}
		</>
	);
}
