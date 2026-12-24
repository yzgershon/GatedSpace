import type { CodexItem, CodexQuestion } from "./types";

// Keep the existing wire format. Older threads contain only this text.
export const dismissedQuestions =
	"The user dismissed these questions without answering. This is not approval; do not assume an answer.\n";

export function formatQuestionReply(
	questions: CodexQuestion[],
	answers: Record<string, string>,
) {
	return questions
		.map((q) => `Question: ${q.question}\nAnswer: ${answers[q.id]}`)
		.join("\n\n");
}

export interface QuestionReply {
	question: string;
	answer?: string;
}

export function questionReplies(item: CodexItem): QuestionReply[] | null {
	if (
		item.kind !== "user" ||
		item.images?.length ||
		item.imagePaths?.length ||
		item.linkedDetails?.imageCount
	)
		return null;
	const text = item.text;
	if (text.startsWith(dismissedQuestions)) {
		const question = text.slice(dismissedQuestions.length);
		return question.trim() ? [{ question }] : null;
	}
	if (!text.startsWith("Question: ")) return null;
	const pairs: QuestionReply[] = [];
	for (const part of text
		.slice("Question: ".length)
		.replaceAll("\r\n", "\n")
		.split("\n\nQuestion: ")) {
		const boundary = part.indexOf("\nAnswer: ");
		if (boundary < 1) return null;
		const question = part.slice(0, boundary);
		const answer = part.slice(boundary + "\nAnswer: ".length);
		if (!question.trim() || !answer.trim()) return null;
		pairs.push({ question, answer });
	}
	return pairs;
}

export function replyPreview(item: CodexItem) {
	const pairs = questionReplies(item);
	return (
		pairs
			?.map(({ question, answer }) => answer ?? `Dismissed · ${question}`)
			.join("\n") ?? item.text
	);
}
