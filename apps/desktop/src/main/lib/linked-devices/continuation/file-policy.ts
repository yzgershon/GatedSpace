import { createHash } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { excludedProjectPath } from "@superset/shared/continuity";
import ignore from "ignore";

// These rules are mandatory on *both* ends. A workspace ignore file can
// narrow access but can never turn a blocked path into an allowed one.
const privateName =
	/^(?:\.dev\.vars.*|\.envrc|\.mcp\.json|\.claude\.json|\.npmrc.*|\.yarnrc.*|\.gitmodules|\.gitattributes|\.gitignore|\.gatedspaceignore|\.DS_Store|desktop\.ini|thumbs\.db|(?:id_(?:rsa|ecdsa|ed25519)|credentials?|google-services|client[_-]?secret|service[-_.]?account|refresh[-_.]?token|private[-_.]?key|keyfile|passwords?|cookies?|tokens?|secrets?|sessions?|accounts?|login|auth|oauth|auth-state|storage[-_]?state)(?:[._-].*)?\.(?:jsonl?|csv|ini|yaml|yml|txt|conf|bak|h|xml|toml)|(?:key|local|keystore)\.properties|login data|web data)$/i;
const privateExtension =
	/\.(?:key|pem|jks|kdbx|keystore|pfx|p12|p8|ovpn|mobileprovision|b64|session|har|sqlite3?|db3?|mdb|dmp|dump|ldb|wal|log|lockb\.tmp|suo|user|tmp|swp|class|pyc|pdb|exe|msi|dll|sys|node|apk|aab|asar|blockmap|zip|tar|7z|rar|gz|tgz)(?:$|[.-](?:bak|old|gz|zip|copy|journal|shm|wal)$)/i;
const localNames = new Set(
	"from-laptop .gatedspace .gatedspace-sync .agents .claude .codex .cursor .local .npm .nvm .bun .pnpm-store .superset .mcp .env .config .vscode .idea .temp .tmp .hg .svn .git .github .githooks .husky .worktrees .worktree .gradle .android .dart_tool .venv venv .tox .venv-dev __pycache__ .pytest_cache .ruff_cache .mypy_cache .pydeps .chart-deps .terraform .firebase .vercel .wrangler .netlify .svelte-kit .nuxt .output .parcel-cache .vite .yarn .angular .expo .nx .trash .secrets .secret .sessions .session .auth .gcloud .data .localdb .tailscale node_modules bower_components vendor dist dist-electron out build coverage target release releases bin obj artifacts .build caches .cache logs cache temp tmp generated .generated localdb .history .obsidian .backup crashpad backups cookies webstorage indexeddb wallets".split(
		" ",
	),
);
const state =
	/^(?:chats?|chat import|chrome-profiles?|chrome-user-data|browser-profiles?|playwright-profile|user[ _-]?data|chromium-profile|local storage|session storage|system profile|profile \d+|\.env.*|\.gs-sync-.*|~\$.*|\$recycle\.bin|system volume information)$/i;

// A mixed development root can contain application state, recovery exports
// and machine repair receipts alongside source checkouts.
const machineData =
	/^(?:.*(?:^|[-_ ])(?:runner[-_ ]state|recovery[-_ ]data|runtime[-_ ]data|browser[-_ ]data|profile[-_ ]data)|filtrsoft[-_ ](?:data|control)|(?:repair-)?codex-(?:browser|helper)-.*|laptop transfer .*\.md|(?:agents|claude|handoff|great-transfer|two-computer-workflow)\.md)$/i;
export function allowedFile(name: string) {
	if (excludedProjectPath(name) || name.split("/").length > 64) return false;
	if (machineData.test(name.split("/")[0] ?? "")) return false;
	if (
		/^(?:_disabled-dev-git(?:-|$)|_gatedspace-rollback(?:-|$)|[^/]+-(?:worktrees|build-archive)|\.codex-(?:staging|backups)|\.(?:npm-cache|pip-cache|firebase-emulators|dotnet))(?:[^/]*)(?:\/|$)/i.test(
			name,
		)
	)
		return false;
	return !name
		.split("/")
		.some(
			(part) =>
				part.length > 240 ||
				localNames.has(part.toLowerCase()) ||
				privateName.test(part) ||
				privateExtension.test(part) ||
				state.test(part) ||
				/^(?:CONIN\$|CONOUT\$|COM[0-9¹²³]|LPT[0-9¹²³])(?:\.|$)|~\d+(?:\.|$)|[\u202a-\u202e\u2066-\u2069]/i.test(
					part,
				),
		);
}

const credential =
	/-----BEGIN (?:[A-Z0-9 ]+ )?(?:PRIVATE|SECRET) KEY|gh[pousr]_[a-zA-Z0-9]{34,}|github_pat_[A-Za-z0-9_]{52,}|AIza[0-9A-Za-z_-]{35}|(?:sk|rk)_(?:live|test)_[0-9a-zA-Z]{18,}|xox[baprs]-[a-zA-Z0-9-]{20,}|\bsk-(?:proj-|ant-|svcacct-)?[a-zA-Z0-9_-]{32,}|AKIA[A-Z0-9]{16}|GOCSPX-[0-9A-Za-z_-]{20,}|ya29\.[\w-]{26,}|tskey-[\w-]{24,}|(?:eyJ[A-Za-z0-9_-]{12,}\.){2}[\w-]{18,}/;
const assigned =
	/(?:https?|postgres(?:ql)?|mysql|mongodb(?:\+srv)?):\/\/[^\s/:@]{1,60}:[^\s/]{5,90}@|bearer\s+[a-z0-9.+=/_-]{26,}|(?:api[_-]?key|secret|password|access[_-]?token|auth[_-]?token|client[_-]?secret|refresh[_-]?token|private[_-]?key|_authtoken)["']?\s{0,20}[:=]\s{0,20}["']?[a-z0-9_./+=!-]{20,}/i;

export const maxFileBytes = 512 * 1024 * 1024;
export const packetBytes = 2 * 1024 * 1024;
export const maxEntries = 250_000;
export const sha = (data: Uint8Array | string) =>
	createHash("sha256").update(data).digest("hex");

// Only collapse CRLF in valid UTF-8 text. All writes still verify the exact bytes.
export class FileDigest {
	private raw = createHash("sha256");
	private normalized = createHash("sha256");
	private decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
	private text = true;
	private tail = "";
	private cr = "";
	private sensitive = false;
	update(buffer: Buffer) {
		this.raw.update(buffer);
		const sample = this.tail + buffer.toString("latin1").replaceAll("\0", "");
		if (credential.test(sample) || assigned.test(sample)) this.sensitive = true;
		this.tail = sample.slice(-512);
		if (!this.text) return;
		if (buffer.includes(0)) {
			this.text = false;
			return;
		}
		try {
			const part = this.cr + this.decoder.decode(buffer, { stream: true });
			this.cr = part.endsWith("\r") ? "\r" : "";
			this.normalized.update(
				(this.cr ? part.slice(0, -1) : part).replaceAll("\r\n", "\n"),
			);
		} catch {
			this.text = false;
		}
	}
	finish() {
		if (this.sensitive) return null;
		const hash = this.raw.digest("hex");
		if (this.text) {
			try {
				this.normalized.update(this.cr + this.decoder.decode());
			} catch {
				this.text = false;
			}
		}
		return { hash, content: this.text ? this.normalized.digest("hex") : hash };
	}
}

export function missing(error: unknown) {
	return (error as NodeJS.ErrnoException)?.code === "ENOENT";
}

export type IgnoreRules = Array<{
	prefix: string;
	rule: ReturnType<typeof ignore>;
}>;
export function ignored(rules: IgnoreRules, name: string, isDir: boolean) {
	return rules.some(({ prefix, rule }) =>
		rule.ignores(name.slice(prefix.length) + (isDir ? "/" : "")),
	);
}
export async function directoryRules(
	root: string,
	prefix: string,
	parents: IgnoreRules,
) {
	const result = [...parents];
	for (const name of [".gitignore", ".gatedspaceignore"]) {
		try {
			const path = join(root, prefix, name);
			const info = await lstat(path);
			if (
				!info.isFile() ||
				info.isSymbolicLink() ||
				info.nlink !== 1 ||
				info.size > 512 * 1024
			)
				throw new Error(
					`Review the ignore file in ${prefix || "this workspace"}.`,
				);
			const lines = await readFile(path, "utf8");
			result.push({ prefix, rule: ignore({ ignorecase: true }).add(lines) });
		} catch (error) {
			if (!missing(error)) throw error;
		}
	}
	return result;
}
