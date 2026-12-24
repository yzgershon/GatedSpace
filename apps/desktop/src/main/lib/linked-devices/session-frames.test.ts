import { expect, test } from "bun:test";
import { applyFrame, diffFrame } from "./rpc";
import { joinReplies, sessionResponse, splitReply } from "./session-frames";

test("session frames preserve escaped JSON, exact UTF-8 boundaries and ordered deltas", () => {
	const replies: string[] = [];
	const receive = joinReplies((reply) => replies.push(reply));
	const boundary = 256 * 1024;
	const raw = `=${"s".repeat(boundary - 2)}🌖末`;
	const original = JSON.stringify({ value: "אבג\n🌕".repeat(120_000) });
	const updated = original.replace("🌕", "🌖");
	const frames = [
		raw,
		`=${original}`,
		diffFrame(original, updated),
		'{"value":true}',
	];
	for (const frame of frames) {
		for (const line of splitReply(frame)) {
			expect(Buffer.byteLength(line)).toBeLessThan(1024 * 1024);
			receive(Buffer.from(line).toString());
		}
	}
	expect(replies).toEqual(frames);
	expect(applyFrame(original, replies[2])).toBe(updated);
});

test("no partial data reaches a pane when a reply is interrupted, interleaved or malformed", () => {
	const replies: string[] = [];
	const part = `>${"x".repeat(256 * 1024)}`;
	for (const bad of ["<final", ">", ">short", `${part}x`]) {
		const receive = joinReplies((value) => replies.push(value));
		expect(() => receive(bad)).toThrow();
	}
	for (const bad of ['={"value":1}', '!{"error":"no"}', "<"]) {
		const receive = joinReplies((value) => replies.push(value));
		receive(part);
		expect(() => receive(bad)).toThrow();
	}
	const receive = joinReplies((value) => replies.push(value));
	receive(part);
	// A reconnect creates a fresh decoder with no outstanding parts.
	joinReplies((value) => replies.push(value))('={"value":"fresh"}');
	expect(replies).toEqual(['={"value":"fresh"}']);
});

test("reassembly is bounded in UTF-8 bytes, independently of the number of parts", () => {
	const part = `>${"界".repeat(256 * 1024)}`;
	const receive = joinReplies(() => {
		throw new Error("unexpected delivery");
	});
	expect(() => {
		for (let i = 0; i < 200; i++) receive(part);
	}).toThrow("Invalid desktop response part");
});

test("multipart replies are only for session reads, never actions or unrelated transfers", () => {
	for (const path of [
		"codexSession.stream",
		"codexSession.earlier",
		"codexSession.linkedItem",
		"claudeSession.stream",
		"claudeSession.history",
		"geminiSession.get",
		"ollama.stream",
	])
		expect(sessionResponse(path)).toBe(true);
	for (const path of [
		"codexSession.send",
		"claudeSession.answerPermission",
		"linkedPreview.frame",
		"linkedSession.mode",
		"folderSync.exchange",
		"other.stream",
		"sessionQueue.enqueue",
	])
		expect(sessionResponse(path)).toBe(false);
});
