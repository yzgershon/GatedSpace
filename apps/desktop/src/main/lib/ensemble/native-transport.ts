import { relative } from "node:path";
import { defaultCodexPermission } from "../../../shared/codex-session/permissions";
import { isCodexUsageLimit } from "../../../shared/codex-session/usage-limit";
import type {
	EnsembleMember,
	EnsembleObservation,
	EnsembleSession,
} from "../../../shared/ensemble";
import { USAGE_CONTINUE_MESSAGE } from "../../../shared/usage-recovery";
import { claudeSessionManager as claude } from "../claude-session/session-manager";
import { CodexRpcError } from "../codex-session/rpc-error";
import { codexSessionManager as codex } from "../codex-session/session-manager";
import { sessionEvents } from "../notifications/session-events";
import { sessionNames } from "../session-names";
import type { EnsembleTransport } from "./engine";
import { deliveryMarker } from "./protocol";

export class NativeEnsembleTransport implements EnsembleTransport {
	// turn/start can reject before recording a user item. A receipt is valid
	// only in this process, for this exact thread, incident and history boundary.
	private refused = new Map<
		string,
		{
			messageId: string;
			conversationId: string;
			lastUserId: string | null;
			incidentId: string;
			text: string;
		}
	>();
	async list(): Promise<EnsembleSession[]> {
		return [
			...codex.listSessions().map(
				(s): EnsembleSession => ({
					provider: "codex",
					key: s.key,
					conversationId: s.threadId,
					title: s.title || "Codex",
					cwd: s.cwd,
					workspaceId: sessionEvents.get(s.key)?.workspaceId,
					role: "Contributor",
					status: s.approvals.length
						? "attention"
						: s.status === "loading"
							? "working"
							: s.status,
				}),
			),
			...claude.listSessions().flatMap((s): EnsembleSession[] => {
				const ctx = claude.getContext(s.key);
				if (!ctx) return [];
				const status = sessionEvents.get(s.key)?.status;
				return [
					{
						...ctx,
						provider: "claude",
						key: s.key,
						conversationId: s.sessionId,
						title:
							sessionNames.get({
								provider: "claude",
								key: s.key,
								id: s.sessionId ?? undefined,
							}) ?? "Claude",
						role: "Contributor",
						status: !s.running
							? "offline"
							: status === "attention" || status === "error"
								? status
								: claude.isBusy(s.key)
									? "working"
									: "idle",
					},
				];
			}),
		];
	}
	async inspect(
		member: EnsembleMember,
		messageId?: string,
	): Promise<EnsembleObservation> {
		const live = (await this.list()).find(
			(s) => s.provider === member.provider && s.key === member.key,
		);
		if (!live) return { status: "offline", conversationId: null };
		const base: EnsembleObservation = {
			status: live.status,
			conversationId: live.conversationId,
			cwd: live.cwd,
		};
		if (!messageId) return base;
		if (member.provider === "codex") {
			const s = codex.get(member.key);
			if (!s) return base;
			const index = s.items.findLastIndex(
				(i) =>
					i.kind === "user" && i.text.startsWith(deliveryMarker(messageId)),
			);
			if (index < 0) {
				const held = this.refused.get(member.key);
				if (
					held &&
					held.messageId === messageId &&
					held.conversationId === s.threadId &&
					held.incidentId === s.usageRecovery?.id &&
					held.lastUserId ===
						(s.items.findLast((i) => i.kind === "user")?.id ?? null)
				) {
					// The refused prompt never started a turn that could own an approval.
					if (s.approvals.length) return { ...base, intervened: true };
					return {
						...base,
						usageLimit: {
							id: held.incidentId,
							resetAt: s.usageRecovery.resetAt,
						},
					};
				}
				return { ...base, intervened: true };
			}
			// A late provider echo is evidence that the original reached the thread.
			if (this.refused.get(member.key)?.messageId === messageId)
				this.refused.delete(member.key);
			const following = s.items.slice(index + 1);
			if (following.some((i) => i.kind === "user"))
				return { ...base, intervened: true };
			if (s.usageRecovery && !s.approvals.length && base.status !== "working")
				return {
					...base,
					usageLimit: {
						id: s.usageRecovery.id,
						resetAt: s.usageRecovery.resetAt,
					},
				};
			const turn = s.items[index].turnId;
			const finished = s.turns?.find((t) => t.id === turn);
			if (
				base.status === "idle" &&
				finished &&
				["interrupted", "failed"].includes(finished.status)
			)
				return {
					...base,
					response: {
						text: s.error || `Native turn ${finished.status}.`,
						successful: false,
					},
				};
			if (base.status === "idle" && finished?.status === "completed")
				return {
					...base,
					response: {
						text: following
							.filter(
								(i) =>
									i.kind === "assistant" &&
									i.turnId === turn &&
									i.phase !== "commentary",
							)
							.map((i) => i.text)
							.join("\n\n"),
						successful: !s.error,
					},
				};
			return base;
		}
		const events = claude.getBufferedEvents(member.key);
		const index = events.findLastIndex(
			(e) =>
				e.type === "local_user_message" &&
				e.text.startsWith(deliveryMarker(messageId)),
		);
		if (index < 0) return { ...base, intervened: true };
		const following = events.slice(index + 1);
		if (following.some((e) => e.type === "local_user_message"))
			return { ...base, intervened: true };
		const recovery = claude.usageRecovery.get(member.key);
		const permissions =
			recovery && events.findLast((e) => e.type === "local_permissions");
		if (recovery && !permissions?.requests.length && base.status !== "working")
			return {
				...base,
				usageLimit: { id: recovery.id, resetAt: recovery.resetAt },
			};
		const result = following
			.filter((e) => e.type === "result")
			.findLast((e) => !e.parent_tool_use_id);
		if (result && base.status !== "working" && base.status !== "attention") {
			const assistant = following.findLast(
				(e) => e.type === "assistant" && !e.parent_tool_use_id,
			);
			const text =
				result.result ||
				(assistant?.type === "assistant"
					? assistant.message.content
							.filter((b) => b.type === "text")
							.map((b) => b.text)
							.join("\n\n")
					: "");
			return { ...base, response: { text, successful: !result.is_error } };
		}
		return base;
	}
	async continueAfterReset(
		member: EnsembleMember,
		messageId: string,
		incidentId: string,
		canResume: () => boolean,
	) {
		const state = await this.inspect(member, messageId);
		if (
			state.intervened ||
			!state.conversationId ||
			state.conversationId !== member.conversationId ||
			(state.cwd && relative(member.cwd, state.cwd)) ||
			state.usageLimit?.id !== incidentId ||
			!canResume()
		)
			throw new Error("The conversation changed before the usage reset.");
		const manager = member.provider === "codex" ? codex : claude;
		const held = this.refused.get(member.key);
		const pending =
			held?.messageId === messageId && held.incidentId === incidentId
				? held
				: undefined;
		const lastUserId =
			member.provider === "codex"
				? (codex.get(member.key)?.items.findLast((i) => i.kind === "user")
						?.id ?? null)
				: null;
		try {
			await manager.usageRecovery.continue(member.key, {
				incidentId,
				canResume,
				message:
					pending?.text ??
					`${deliveryMarker(messageId)}\n${USAGE_CONTINUE_MESSAGE} Finish the same Flock delivery using the ensemble response format.`,
			});
			if (pending) this.refused.delete(member.key);
		} catch (error) {
			const next = this.confirmedQuotaRefusal(member, lastUserId, error);
			if (!next || next === incidentId) throw error;
			if (pending) pending.incidentId = next;
			return "waiting-reset" as const;
		}
	}
	private confirmedQuotaRefusal(
		member: EnsembleMember,
		lastUserId: string | null,
		error: unknown,
	) {
		if (
			member.provider !== "codex" ||
			!(error instanceof CodexRpcError) ||
			!isCodexUsageLimit(error)
		)
			return;
		const current = codex.get(member.key);
		if (
			current?.threadId &&
			current.threadId === member.conversationId &&
			current.usageRecovery &&
			(current.items.findLast((i) => i.kind === "user")?.id ?? null) ===
				lastUserId
		)
			return current.usageRecovery.id;
	}
	async refreshReset(member: EnsembleMember) {
		const manager = member.provider === "codex" ? codex : claude;
		await manager.usageRecovery.refresh(member.key);
	}
	async send(
		member: EnsembleMember,
		text: string,
		messageId: string,
		canSend?: () => boolean,
	) {
		const before = await this.inspect(member);
		if (
			(canSend &&
				(!canSend() || (before.cwd && relative(member.cwd, before.cwd)))) ||
			before.status !== "idle" ||
			(member.conversationId && before.conversationId !== member.conversationId)
		)
			throw new Error("The session became busy or changed before delivery.");
		if (member.provider === "codex") {
			const state = codex.get(member.key);
			if (!state) throw new Error("Codex disconnected.");
			this.refused.delete(member.key);
			const lastUserId =
				state.items.findLast((i) => i.kind === "user")?.id ?? null;
			try {
				await codex.send({
					key: member.key,
					text,
					model: state.model,
					effort: state.effort,
					fast: state.fast,
					plan: state.plan,
					canSend,
					permission:
						state.permission ??
						(canSend ? "default" : defaultCodexPermission()),
				});
			} catch (error) {
				const incidentId =
					canSend && this.confirmedQuotaRefusal(member, lastUserId, error);
				if (!incidentId || !member.conversationId) throw error;
				this.refused.set(member.key, {
					messageId,
					conversationId: member.conversationId,
					lastUserId,
					incidentId,
					text,
				});
				return "waiting-reset" as const;
			}
		} else claude.send(member.key, text);
	}
	async interrupt(member: EnsembleMember) {
		if (member.provider === "codex") await codex.interrupt(member.key);
		else claude.interrupt(member.key);
	}
}
