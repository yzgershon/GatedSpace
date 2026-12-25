import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { record, text } from "shared/codex-session/types";
import {
	addClaudeProfile,
	getClaudeProfile,
	renameClaudeProfile,
	verifiedClaudeProfile,
} from "../claude-profile";
import { CodexTransport } from "../codex-session/transport";
import { ensureSecureDir, secureExistingFile } from "../secure-file";
import { ClaudeBrowserLogin } from "./claude-login";
import { accountNickname, codexProfiles } from "./codex-profiles";
import { macClaudeStatus } from "./mac-claude-status";

export type AccountProvider = "claude" | "codex";
export interface AccountLogin {
	id: string;
	provider: AccountProvider;
	accountId: string;
	status: "starting" | "waiting" | "connected" | "error" | "cancelled";
	error?: string;
	authUrl?: string;
	acceptsCode?: boolean;
	browserError?: string;
}

/** Credentials stay in main. Each browser login writes only its own profile. */
export class AgentAccounts {
	private job?: AccountLogin;
	private cancelLogin?: () => void;
	private expiry?: ReturnType<typeof setTimeout>;
	private claudeLogin?: ClaudeBrowserLogin;
	constructor(
		private readonly openBrowser: (url: string) => Promise<unknown>,
		private readonly profiles = codexProfiles,
		private readonly loginTransport = (home: string) =>
			new CodexTransport(undefined, {
				env: {
					CODEX_HOME: home,
					OPENAI_API_KEY: undefined,
					CODEX_API_KEY: undefined,
				},
				config: ['cli_auth_credentials_store="file"'],
			}),
	) {}
	status(id: string) {
		if (this.job?.id !== id) throw new Error("Sign-in has expired. Try again.");
		return { ...this.job };
	}
	async reopenBrowser(id: string) {
		const job = this.job;
		if (!job || job.id !== id || job.status !== "waiting" || !job.authUrl)
			throw new Error("Start a new sign-in to open its browser page.");
		await this.openBrowser(job.authUrl);
		delete job.browserError;
	}
	submitCode(id: string, code: string) {
		if (
			this.job?.id !== id ||
			this.job.provider !== "claude" ||
			this.job.status !== "waiting" ||
			!this.claudeLogin
		)
			throw new Error("This sign-in has ended. Start a new sign-in.");
		this.claudeLogin.submitCode(code);
	}
	async begin(provider: AccountProvider, nickname: string, accountId?: string) {
		if (provider === "claude" && accountId && process.platform === "darwin")
			await verifiedClaudeProfile(true);
		if (this.job && ["starting", "waiting"].includes(this.job.status))
			throw new Error("Finish or cancel the current sign-in first.");
		let home: string;
		let id: string;
		if (provider === "codex") {
			const profile = accountId
				? this.profiles.get(accountId)
				: this.profiles.add(nickname);
			home = profile.home;
			id = profile.id;
		} else {
			const profiles = getClaudeProfile().profiles;
			const label = accountNickname(
				nickname,
				profiles.filter((p) => p.id !== accountId).map((p) => p.label),
			);
			const profile = accountId
				? profiles.find((p) => p.id === accountId)
				: addClaudeProfile(label);
			if (!profile) throw new Error("Claude account not found.");
			// Reauthentication must never overwrite a live profile's credentials.
			if (profile.ready)
				throw new Error(
					"This account is already connected. Add a new account to sign in as someone else.",
				);
			if (
				accountId &&
				process.platform === "darwin" &&
				!macClaudeStatus.signedOut(profile.configDir)
			)
				throw new Error(
					"Could not verify this Claude Code profile. Recheck your sign-in before trying again.",
				);
			home = profile.configDir;
			id = profile.id;
			if (accountId) renameClaudeProfile(accountId, label);
		}
		if (provider === "codex" && existsSync(join(home, "auth.json")))
			throw new Error(
				"This account is already connected. Add a new account for a different login.",
			);
		if (provider === "codex" && accountId)
			this.profiles.rename(accountId, nickname);
		ensureSecureDir(home);
		const job: AccountLogin = {
			id: randomUUID(),
			provider,
			accountId: id,
			status: "starting",
		};
		this.job = job;
		this.expiry = setTimeout(
			() => this.finish(job, "error", "Browser sign-in timed out. Try again."),
			5 * 60_000,
		);
		this.expiry.unref?.();
		void (
			provider === "codex"
				? this.loginCodex(job, home)
				: this.loginClaude(job, home)
		).catch(() =>
			this.finish(
				job,
				"error",
				"Sign-in failed. Check that the CLI is installed and try again.",
			),
		);
		return { ...job };
	}
	cancel(id: string) {
		if (this.job?.id === id) this.finish(this.job, "cancelled");
	}
	private finish(
		job: AccountLogin,
		status: AccountLogin["status"],
		error?: string,
	) {
		if (this.job !== job || !["starting", "waiting"].includes(job.status))
			return;
		job.status = status;
		job.error = error;
		delete job.authUrl;
		delete job.acceptsCode;
		delete job.browserError;
		clearTimeout(this.expiry);
		this.cancelLogin?.();
		this.cancelLogin = undefined;
		this.claudeLogin = undefined;
	}
	private async loginCodex(job: AccountLogin, home: string) {
		const transport = this.loginTransport(home);
		let loginId = "";
		this.cancelLogin = () => transport.dispose();
		transport.on("notification", async (message: unknown) => {
			const event = record(message);
			const params = record(event.params);
			if (
				event.method !== "account/login/completed" ||
				(loginId && params.loginId !== loginId) ||
				this.job !== job ||
				job.status !== "waiting"
			)
				return;
			if (!params.success) {
				this.finish(
					job,
					"error",
					"Browser sign-in did not complete. Try again.",
				);
				return;
			}
			try {
				const result = record(
					await transport.request("account/read", { refreshToken: false }),
				);
				if (
					record(result.account).type !== "chatgpt" ||
					!existsSync(join(home, "auth.json"))
				)
					throw new Error("No saved account");
				secureExistingFile(join(home, "auth.json"));
				this.finish(job, "connected");
			} catch {
				this.finish(job, "error", "Could not verify this account. Try again.");
			}
		});
		const result = record(
			await transport.request("account/login/start", { type: "chatgpt" }),
		);
		loginId = text(result.loginId);
		if (!loginId) throw new Error("Missing sign-in identifier");
		if (this.job !== job || job.status !== "starting") {
			transport.dispose();
			return;
		}
		const url = new URL(text(result.authUrl));
		if (
			url.protocol !== "https:" ||
			url.username ||
			url.password ||
			url.port ||
			!["auth.openai.com", "auth0.openai.com", "chatgpt.com"].includes(
				url.hostname,
			)
		)
			throw new Error("Unexpected sign-in URL");
		job.status = "waiting";
		job.authUrl = url.href;
		try {
			await this.openBrowser(url.href);
		} catch {
			job.browserError =
				"The browser did not open. Use Open sign-in page to try again.";
		}
	}
	private async loginClaude(job: AccountLogin, home: string) {
		const login = new ClaudeBrowserLogin(home, (progress) => {
			if (this.job === job && job.status === "waiting")
				Object.assign(job, progress);
		});
		this.claudeLogin = login;
		this.cancelLogin = () => login.cancel();
		job.status = "waiting";
		await login.run();
		if (this.job !== job || job.status !== "waiting") return;
		if (process.platform === "darwin") macClaudeStatus.connected(home);
		secureExistingFile(join(home, ".credentials.json"));
		this.finish(job, "connected");
	}
}

/** Use the CLI to renew credentials; never invent or store a second OAuth flow. */
const renewals = new Map<
	string,
	Promise<Awaited<ReturnType<typeof readCodexAccountTokens>>>
>();
export function codexAccountTokens(id: string) {
	let pending = renewals.get(id);
	if (!pending) {
		pending = readCodexAccountTokens(id).finally(() => renewals.delete(id));
		renewals.set(id, pending);
	}
	return pending;
}
async function readCodexAccountTokens(id: string) {
	const profile = codexProfiles.get(id);
	const helper = new CodexTransport(undefined, {
		env: {
			CODEX_HOME: profile.home,
			OPENAI_API_KEY: undefined,
			CODEX_API_KEY: undefined,
		},
		config: ['cli_auth_credentials_store="file"'],
	});
	try {
		const result = record(
			await helper.request("account/read", { refreshToken: true }),
		);
		if (!result.account)
			throw new Error("Sign in to this Codex account first.");
		const tokens = record(
			record(JSON.parse(readFileSync(join(profile.home, "auth.json"), "utf8")))
				.tokens,
		);
		const accessToken = text(tokens.access_token);
		const chatgptAccountId = text(tokens.account_id);
		if (!accessToken || !chatgptAccountId)
			throw new Error("This account needs a browser sign-in.");
		secureExistingFile(join(profile.home, "auth.json"));
		return {
			accessToken,
			chatgptAccountId,
			chatgptPlanType: text(record(result.account).planType) || null,
		};
	} finally {
		helper.dispose();
	}
}

export function accountCodexTransport(id: string) {
	// The normal Codex home holds settings, skills, and transcripts. External auth
	// is process-local, so this never overwrites that home's saved credentials.
	const transport = new CodexTransport(undefined, {
		env: { OPENAI_API_KEY: undefined, CODEX_API_KEY: undefined },
		authenticate: async (request) => {
			await request("account/login/start", {
				type: "chatgptAuthTokens",
				...(await codexAccountTokens(id)),
			});
		},
	});
	transport.on("request", async (message: unknown) => {
		const event = record(message);
		if (
			event.method !== "account/chatgptAuthTokens/refresh" ||
			(typeof event.id !== "string" && typeof event.id !== "number")
		)
			return;
		try {
			transport.respond(event.id, await codexAccountTokens(id));
		} catch {
			transport.reject(
				event.id,
				"Add or select a connected account through Swap account.",
			);
		}
	});
	return transport;
}
