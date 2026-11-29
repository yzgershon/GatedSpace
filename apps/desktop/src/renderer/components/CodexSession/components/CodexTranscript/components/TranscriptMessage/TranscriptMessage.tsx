import { ConversationMessage } from "renderer/components/SessionConversation/ConversationMessage";
import type { CodexItem } from "shared/codex-session/types";
import { PinnedUserMessage } from "./PinnedUserMessage";
import { TranscriptImages } from "./TranscriptImages";

export function TranscriptMessage({
	item,
	sticky,
	sessionKey,
}: {
	item: CodexItem;
	sticky?: boolean;
	sessionKey?: string;
}) {
	if (!item.text && !item.images?.length && !item.imagePaths?.length)
		return null;
	if (sticky && item.kind === "user")
		return <PinnedUserMessage item={item} sessionKey={sessionKey} />;
	return (
		<ConversationMessage
			id={item.id}
			user={item.kind === "user"}
			text={item.text}
			commentary={item.phase === "commentary"}
			attachments={<TranscriptImages item={item} sessionKey={sessionKey} />}
		/>
	);
}
