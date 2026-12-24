import { ConversationMessage } from "renderer/components/SessionConversation/ConversationMessage";
import {
	questionReplies,
	replyPreview,
} from "shared/codex-session/question-reply";
import type { CodexItem } from "shared/codex-session/types";
import { PinnedUserMessage } from "./PinnedUserMessage";
import { QuestionReplyMessage } from "./QuestionReply";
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
	if (
		!item.text &&
		!item.images?.length &&
		!item.imagePaths?.length &&
		!item.linkedDetails?.imageCount
	)
		return null;
	if (sticky && item.kind === "user")
		return (
			<PinnedUserMessage
				item={{ ...item, text: replyPreview(item) }}
				sessionKey={sessionKey}
			/>
		);
	const replies = questionReplies(item);
	if (replies)
		return (
			<QuestionReplyMessage
				id={item.id}
				replies={replies}
				pending={!!item.pendingQuestionId}
			/>
		);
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
