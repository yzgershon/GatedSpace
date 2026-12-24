import { randomUUID } from "node:crypto";
import { lstat, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, relative } from "node:path";
import { record } from "shared/codex-session/types";
import type { SessionRef } from "shared/linked-devices";
import { z } from "zod";
import { SUPERSET_HOME_DIR } from "../../app-environment";
import { claudeSessionManager as claude } from "../../claude-session/session-manager";
import {
	canResumeUnderConfigDir,
	loadSessionTranscript,
} from "../../claude-session/transcript";
import { resolveActiveConfigDir } from "../../claude-session/transport";
import { findSessionFiles } from "../../claude-sessions";
import { codexSessionManager as codex } from "../../codex-session/session-manager";
import { findCodexRolloutPath } from "../../codex-sessions";
import { isNativeSessionBusy } from "../../continuity/native-sessions";
import { ollamaSessions } from "../../ollama/session-manager";
import {
	ensureSecureDir,
	secureExistingFile,
} from "../../secure-file/secure-file";
import type { createDesktopAgents } from "../agents";
import type { NativeBridge } from "./handoff";
import { transcriptSink, transcriptSource } from "./history";
import { ollamaSink, ollamaSource } from "./ollama-history";

type Agents = ReturnType<typeof createDesktopAgents>;
function blocked(): never {
	throw new Error(
		"Finish or stop the running turn, answer open requests and clear queued messages before continuing.",
	);
}
function unsupported(): never {
	throw new Error(
		"This provider cannot import native history on another computer. Use its linked pane instead.",
	);
}
async function validateCodex(
	id: string,
	path: string,
	cwd: string,
	paginated: boolean,
) {
	const response = record(
		await codex.transport.request("thread/resume", {
			threadId: id,
			path,
			cwd,
			runtimeWorkspaceRoots: [cwd],
			approvalPolicy: "on-request",
			sandbox: "workspace-write",
			excludeTurns: true,
		}),
	);
	const thread = record(response.thread);
	if (thread.id !== id)
		throw new Error("Codex returned a different conversation.");
	try {
		if (typeof thread.cwd !== "string" || relative(cwd, thread.cwd))
			throw new Error("Codex opened the wrong folder.");
		if (paginated) {
			const items = record(
				await codex.transport.request("thread/items/list", {
					threadId: id,
					cursor: null,
					limit: 5,
					sortDirection: "desc",
				}),
			).data;
			if (Array.isArray(items) && items.length) return;
		} else {
			const result = record(
				await codex.transport.request("thread/read", {
					threadId: id,
					includeTurns: true,
				}),
			);
			const turns = record(result.thread).turns;
			if (
				Array.isArray(turns) &&
				turns.some((t) => {
					const items = record(t).items;
					return Array.isArray(items) && items.length;
				})
			)
				return;
		}
		throw new Error(
			"Codex could not reopen the saved messages. The original is still available.",
		);
	} finally {
		await codex.transport
			.request("thread/unsubscribe", { threadId: id })
			.catch(() => {});
	}
}

export function nativeBridge(agents: Agents): NativeBridge {
	const ollamaRoot = join(SUPERSET_HOME_DIR, "ollama-sessions");
	async function workspace(id: string) {
		const value = agents.workspaces().find((w) => w.id === id);
		if (
			!value ||
			!(await lstat(value.cwd)).isDirectory() ||
			relative(value.cwd, await realpath(value.cwd))
		)
			throw new Error(
				"Choose an available workspace on the receiving computer.",
			);
		return value.cwd;
	}
	async function checked(ref: SessionRef) {
		const { key, provider, workspaceId, sessionId } = ref;
		const current = agents.sessions().get(key);
		if (
			!current ||
			current.workspaceId !== workspaceId ||
			current.provider !== provider ||
			current.sessionId !== sessionId
		)
			throw new Error("This session changed. Open it again before continuing.");
		if (
			current.status === "working" ||
			current.status === "attention" ||
			(await agents.queued(key))
		)
			blocked();
		const cwd = await workspace(workspaceId);
		if (provider === "gemini") unsupported();
		if (provider === "ollama") {
			if (await ollamaSessions.isBusy(key)) blocked();
		} else {
			if (!sessionId || !z.uuid().safeParse(sessionId).success)
				throw new Error("Choose a session with saved messages.");
			if (isNativeSessionBusy(provider, sessionId)) blocked();
			const recovery = (provider === "claude" ? claude : codex).usageRecovery;
			if (recovery.isContinuing(key) || recovery.get(key)?.autoContinue)
				throw new Error("Cancel auto-continue on this computer first.");
			if (provider === "codex") {
				const s = codex.get(key);
				if (
					s &&
					(s.approvals.length ||
						relative(s.cwd, cwd) ||
						s.status === "loading" ||
						s.status === "working")
				)
					blocked();
			} else {
				const s = claude.getContext(key);
				const approval = claude
					.getBufferedEvents(key)
					.findLast((event) => event.type === "local_permissions");
				if (
					(s && relative(s.cwd, cwd)) ||
					claude.isBusy(key) ||
					(approval?.type === "local_permissions" && approval.requests.length)
				)
					blocked();
			}
		}
		return { source: current, cwd };
	}
	return {
		verify: async (ref) => {
			await checked(ref);
		},
		async export(ref) {
			const { source, cwd } = await checked(ref);
			const { provider, key } = source;
			if (provider === "ollama")
				return { source, input: await ollamaSource(ollamaRoot, key) };
			if (provider === "gemini") unsupported();
			const id = z.uuid().parse(source.sessionId);
			let file: string | null;
			if (provider === "claude") {
				const candidates = findSessionFiles(id);
				const account = claude.getAttachment(key)?.configDir;
				if (
					candidates.length !== 1 ||
					(account && !canResumeUnderConfigDir(account, id))
				)
					throw new Error(
						"Open this conversation under its original Claude account first.",
					);
				file = await realpath(candidates[0]);
			} else file = findCodexRolloutPath(id);
			if (!file) throw new Error("This session has no saved conversation yet.");
			return {
				source,
				input: await transcriptSource({
					file,
					id,
					cwd,
					provider,
					parent: findCodexRolloutPath,
				}),
			};
		},
		async import({ source, workspaceId, bytes }) {
			const cwd = await workspace(workspaceId);
			const { provider } = source;
			const key = `pane-${randomUUID()}`;
			const id = randomUUID();
			const ref: SessionRef = {
				key,
				provider,
				title: source.title,
				manualTitle: true,
				workspaceId,
				status: "dormant",
				sessionId: provider === "ollama" ? undefined : id,
			};
			const verifyWorkspace = async () => {
				if (relative(cwd, await workspace(workspaceId)))
					throw new Error("The target workspace moved.");
			};
			if (provider === "gemini") unsupported();
			if (provider === "ollama")
				return {
					ref,
					output: ollamaSink(ollamaRoot, key, bytes),
					verify: verifyWorkspace,
				};
			const sourceId = z.uuid().parse(source.sessionId);
			const config = resolveActiveConfigDir();
			let destination: string;
			if (provider === "codex") {
				const now = new Date().toISOString();
				destination = join(
					process.env.CODEX_HOME || join(homedir(), ".codex"),
					"sessions",
					now.slice(0, 4),
					now.slice(5, 7),
					now.slice(8, 10),
					"rollout-" +
						now.slice(0, 19).replaceAll(":", "-") +
						"-" +
						id +
						".jsonl",
				);
			} else {
				if (!config)
					throw new Error("Set up Claude on the receiving computer first.");
				destination = join(
					config,
					"projects",
					cwd.replace(/[^A-Za-z0-9]/g, "-"),
					`${id}.jsonl`,
				);
			}
			ensureSecureDir(dirname(destination));
			let paginated = false;
			const output = await transcriptSink({
				destination,
				provider,
				sourceId,
				id,
				cwd,
				published: (mode) => {
					paginated = mode === "paginated";
				},
			});
			return {
				ref,
				output,
				async verify() {
					await verifyWorkspace();
					secureExistingFile(destination);
					if (provider === "codex")
						await validateCodex(id, destination, cwd, paginated);
					else if (
						!config ||
						config !== resolveActiveConfigDir() ||
						!canResumeUnderConfigDir(config, id) ||
						!(await loadSessionTranscript(id)).length
					)
						throw new Error(
							"Could not reopen Claude history in the selected account.",
						);
				},
			};
		},
		publish: (ref) => agents.adopt(ref),
	};
}
