import { createHash } from "node:crypto";
import {
	type LinkedCall,
	type SessionRef,
	sessionRefSchema,
	supportsOllama,
} from "shared/linked-devices";
import { z } from "zod";

const queue = [
	"get",
	"enqueue",
	"edit",
	"beginEdit",
	"replace",
	"remove",
	"pause",
	"resume",
	"steer",
	"stream",
];
const recovery = ["continueAfterUsageLimit", "autoContinueAfterUsageLimit"];
const allowed = {
	claude: [
		"stream",
		"limits",
		"models",
		"history",
		"cost",
		"isRunning",
		"send",
		"interrupt",
		"answerPermission",
		"runCommand",
		"continueStoppedTurn",
		...recovery,
	],
	codex: [
		"stream",
		"models",
		"account",
		"limits",
		"skills",
		"send",
		"command",
		"interrupt",
		"answer",
		"earlier",
		"attachment",
		"linkedItem",
		...recovery,
	],
	gemini: [
		"stream",
		"get",
		"setOption",
		"send",
		"interrupt",
		"respondPermission",
	],
	ollama: ["stream", "send", "stop", "models"],
};

export function authorize(
	path: string,
	ref: SessionRef,
	input: Record<string, unknown>,
	subscription: boolean,
) {
	const [name, method, ...rest] = path.split(".");
	const isQueue = name === "sessionQueue";
	const matches = isQueue
		? (ref.provider === "claude" || ref.provider === "codex") &&
			queue.includes(method)
		: name ===
				(ref.provider === "ollama" ? "ollama" : `${ref.provider}Session`) &&
			allowed[ref.provider].includes(method);
	if (
		(ref.provider === "ollama" && !supportsOllama()) ||
		input.key !== ref.key ||
		input.workspaceId !== ref.workspaceId ||
		!matches ||
		rest.length ||
		(method === "stream") !== subscription
	)
		throw new Error("This action isn’t available on this linked pane.");
	if (
		(method === "history" || method === "cost") &&
		(!ref.sessionId || ref.sessionId !== input.sessionId)
	)
		throw new Error("This conversation has changed. Reopen the pane.");
	if (
		isQueue &&
		input.prompt &&
		z.object({ provider: z.string() }).parse(input.prompt).provider !==
			ref.provider
	)
		throw new Error("The queued prompt belongs to another agent.");
}

// A saved tab can be renamed without starting the agent. Resolve the name
// from the host catalog, never from a caller-supplied native conversation ID.
const renameInput = sessionRefSchema
	.pick({
		key: true,
		workspaceId: true,
		provider: true,
		sessionId: true,
	})
	.extend({ title: z.string().trim().min(1).max(120).nullable() })
	.strict();

export function resolveSessionRename(
	input: unknown,
	sessions: ReadonlyMap<string, SessionRef>,
) {
	const request = renameInput.parse(input);
	const ref = sessions.get(request.key);
	if (
		!ref ||
		ref.key !== request.key ||
		ref.workspaceId !== request.workspaceId ||
		ref.provider !== request.provider ||
		ref.sessionId !== request.sessionId
	)
		throw new Error(
			"This conversation changed. Reopen the desktop session and try again.",
		);
	return {
		ref: {
			provider: ref.provider,
			key: ref.key,
			id: ref.provider === "ollama" ? undefined : ref.sessionId,
		},
		title: request.title,
	};
}

const readOnly = new Set([
	"get",
	"models",
	"limits",
	"account",
	"history",
	"cost",
	"skills",
	"attachment",
	"linkedItem",
	"isRunning",
]);
export class SingleDelivery {
	constructor(private readonly limit = 512) {}
	private readonly seen = new Map<
		string,
		{ hash: string; expires: number; promise: Promise<unknown> }
	>();

	/** Keep only a small result, never the prompt or its attachments. Prompts
	 * are never automatically replayed on a disconnect, even after this TTL. */
	invoke(op: LinkedCall, run: () => Promise<unknown>): Promise<unknown> {
		if (
			readOnly.has(op.path.split(".")[1]) ||
			op.path === "codexSession.earlier"
		)
			return run();
		const id = z.uuid().parse(op.requestId);
		const now = Date.now();
		for (const [key, entry] of this.seen) {
			if (entry.expires <= now) this.seen.delete(key);
		}
		const hash = createHash("sha256")
			.update(JSON.stringify([op.path, op.input]))
			.digest("hex");
		const prior = this.seen.get(id);
		if (prior) {
			if (hash !== prior.hash)
				throw new Error("Conflicting request. Check the active session.");
			return prior.promise;
		}
		if (this.seen.size >= this.limit)
			throw new Error("Too many simultaneous changes. Wait a moment.");
		const promise = Promise.resolve().then(run);
		this.seen.set(id, { hash, promise, expires: now + 120_000 });
		return promise;
	}
}
