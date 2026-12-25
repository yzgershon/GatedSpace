import { z } from "zod";
import { type ContinuationState, deviceFeatures } from "./linked-continuation";

export const LINK_PROTOCOL = 1;
// The portable Link Preview already uses 41823 on the same Tailscale IP.
// Keep the installed profiles independent, including during first pairing.
export const LINK_PORT = 41824;
export const PAIR_WINDOW_MS = 120_000;

export const computerSchema = z.object({
	id: z.string().min(1).max(128),
	name: z.string().min(1).max(128),
});
export type Computer = z.infer<typeof computerSchema>;
export type NearbyComputer = Computer & { online: boolean };

export const paneKeySchema = z
	.string()
	.regex(
		/^pane-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
	);
export const workspaceIdSchema = z.string().regex(/^[a-z0-9_-]{1,90}$/i);
export const previewIdSchema = z
	.string()
	.regex(
		/^agent-browser-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
	);
export const previewTabSchema = z.object({
	tabId: previewIdSchema,
	title: z.string().max(160),
	active: z.boolean(),
	revealId: z.uuid().optional(),
});
export type PreviewTab = z.infer<typeof previewTabSchema>;
export const claudeMode = z.enum([
	"manual",
	"acceptEdits",
	"plan",
	"bypassPermissions",
]);
export const codexMode = z.enum([
	"default",
	"plan",
	"full-access",
	"read-only",
]);
export const sessionRefSchema = z.object({
	key: paneKeySchema,
	provider: z.enum(["claude", "codex", "gemini", "ollama"]),
	workspaceId: workspaceIdSchema,
	title: z.string().trim().max(256),
	manualTitle: z.boolean().optional(),
	sessionId: z
		.string()
		.regex(/^[a-zA-Z0-9_-]{1,200}$/)
		.optional(),
	status: z
		.enum(["dormant", "idle", "working", "attention", "completed", "error"])
		.optional(),
	turnId: z.string().max(512).optional(),
	usageBlocked: z.boolean().optional(),
	mode: claudeMode.optional(),
	codexMode: codexMode.optional(),
	previews: z.array(previewTabSchema).max(16).optional(),
});
export type SessionRef = z.infer<typeof sessionRefSchema>;
export const publishedLayoutSchema = z.object({
	organizationId: z
		.string()
		.regex(/^[a-zA-Z0-9_-]{1,128}$/)
		.nullable(),
	workspaceIds: z.array(workspaceIdSchema).max(4096),
	sessions: z.array(sessionRefSchema).max(4096),
});
export type PublishedLayout = z.infer<typeof publishedLayoutSchema>;

export const hostCatalogSchema = z.object({
	machineId: z.string().regex(/^[A-Za-z0-9-]{1,48}$/),
	workspaceReady: z.boolean().optional(),
	supportsRename: z.boolean().optional(),
	supportsSessionModes: z.boolean().optional(),
	supportsPreviews: z.boolean().optional(),
	supportsPreviewViewport: z.boolean().optional(),
	supportsOllama: z.boolean().optional(),
	continuation: deviceFeatures.optional(),
	sessions: z.array(sessionRefSchema).max(4096),
});
export type HostCatalog = z.infer<typeof hostCatalogSchema>;

// Older Windows hosts predate the capability flag and support local models.
export function supportsOllama(
	host?: Pick<HostCatalog, "supportsOllama"> | null,
	platform: string = process.platform,
) {
	return platform !== "darwin" && host?.supportsOllama !== false;
}

export function visibleHostCatalog(
	catalog: HostCatalog,
	platform: string = process.platform,
): HostCatalog {
	if (supportsOllama(catalog, platform)) return catalog;
	return {
		...catalog,
		supportsOllama: false,
		sessions: catalog.sessions.filter((ref) => ref.provider !== "ollama"),
	};
}

export interface LinkChallenge {
	id: string;
	code: string;
	computer: Computer;
	incoming: boolean;
	expiresAt: number;
	confirmed: boolean;
}

export interface LinkedStatus {
	continuation?: ContinuationState;
	self: Computer | null;
	hosting: boolean;
	keepAwake: boolean;
	listening: boolean;
	client: Computer | null;
	clientConnected: boolean;
	acceptUntil: number | null;
	challenge: LinkChallenge | null;
	connectingTo: Computer | null;
	desktop: (Computer & { machineId: string; cacheId: string }) | null;
	online: boolean;
	proxy: { url: string; token: string } | null;
	catalog: HostCatalog | null;
	incoming: SessionRef[];
	error: string | null;
}

export const emptyLinkStatus: LinkedStatus = {
	self: null,
	hosting: false,
	keepAwake: false,
	listening: false,
	client: null,
	clientConnected: false,
	acceptUntil: null,
	challenge: null,
	connectingTo: null,
	desktop: null,
	online: false,
	proxy: null,
	catalog: null,
	incoming: [],
	error: null,
};

export const linkedCallSchema = z.object({
	requestId: z.uuid().optional(),
	machineId: z.string().min(1).max(256),
	path: z
		.string()
		.regex(/^[a-zA-Z]+\.[a-zA-Z]+$/)
		.max(96),
	input: z.unknown(),
});
export type LinkedCall = z.infer<typeof linkedCallSchema>;

export function linkedPaneId(
	machineId: string,
	workspaceId: string,
	key: string,
) {
	if (!/^[a-zA-Z0-9-]{1,48}$/.test(machineId))
		throw new Error("Invalid linked computer.");
	return (
		"linked_" +
		machineId +
		"_" +
		workspaceIdSchema.parse(workspaceId) +
		"_" +
		paneKeySchema.parse(key)
	);
}
export function linkedPane(key: unknown) {
	if (typeof key !== "string" || !key.startsWith("linked_")) return null;
	const match =
		/^linked_([a-zA-Z0-9-]{1,48})_([a-zA-Z0-9_-]{1,90})_(pane-[a-fA-F0-9-]+)$/.exec(
			key,
		);
	if (!match || !paneKeySchema.safeParse(match[3]).success) return null;
	return { machineId: match[1], workspaceId: match[2], key: match[3] };
}
