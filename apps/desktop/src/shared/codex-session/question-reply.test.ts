import { expect, test } from "bun:test";
import {
	dismissedQuestions,
	formatQuestionReply,
	questionReplies,
	replyPreview,
} from "./question-reply";
import type { CodexItem } from "./types";

const user = (text: string): CodexItem => ({
	kind: "user",
	id: "id",
	turnId: "turn",
	title: "",
	text,
});

test("answers preserve the original wire format and historical multiline replies", () => {
	const text = formatQuestionReply(
		[
			{ id: "a", question: "Which one?", options: ["Both"] },
			{ id: "b", question: "Anything else?\nDetails welcome.", options: [] },
		],
		{ a: "Both", b: "Keep it simple.\n\nPlease include tests." },
	);
	expect(text).toBe(
		"Question: Which one?\nAnswer: Both\n\nQuestion: Anything else?\nDetails welcome.\nAnswer: Keep it simple.\n\nPlease include tests.",
	);
	expect(questionReplies(user(text.replaceAll("\n", "\r\n")))).toEqual([
		{ question: "Which one?", answer: "Both" },
		{
			question: "Anything else?\nDetails welcome.",
			answer: "Keep it simple.\n\nPlease include tests.",
		},
	]);
	expect(replyPreview(user(text))).toBe(
		"Both\nKeep it simple.\n\nPlease include tests.",
	);
});

test("dismissals have no answer and ordinary text, assistant messages, and images keep their normal display", () => {
	const item = user("Question: Which one?\nAnswer: Both");
	expect(questionReplies(user(`${dismissedQuestions}Proceed?`))).toEqual([
		{ question: "Proceed?" },
	]);
	expect(replyPreview(user(`${dismissedQuestions}Proceed?`))).toBe(
		"Dismissed · Proceed?",
	);
	for (const other of [
		{ ...item, kind: "assistant" as const },
		{ ...item, images: ["abc"] },
		{ ...item, linkedDetails: { threadId: "t", imageCount: 1 } },
		user(`Sample ${item.text}`),
		user("Question: Are we there?"),
		user("Question: Which?\nAnswer: "),
		user(`${item.text}\n\nQuestion: missing`),
	])
		expect(questionReplies(other)).toBeNull();
});
