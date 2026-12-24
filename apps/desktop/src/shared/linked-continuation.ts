import { z } from "zod";
export const catalogWorkspace = z.object({
	id: z.string().min(1).max(90),
	name: z.string().max(256),
	project: z.string().max(256),
});

// All renderer identifiers select already-published workspaces or panes.
// No paths, transcript bytes or credentials pass through renderer state.
export const deviceFeatures = z.object({
	version: z.literal(1),
	available: z.boolean(),
	workspaces: z.array(catalogWorkspace).max(4096),
	workspace: z
		.object({
			id: z.string().min(1).max(90),
			grant: z.uuid(),
			revision: z.number().int().nonnegative(),
		})
		.optional(),
	request: z
		.object({
			id: z.uuid(),
			key: z.string().max(90),
			title: z.string().max(256),
			until: z.number(),
		})
		.optional(),
});
export type DeviceFeatures = z.infer<typeof deviceFeatures>;

export interface WorkspaceChoice {
	id: string;
	name: string;
	project: string;
	cwd: string;
}
export interface CompareCounts {
	equal: number;
	lineEndings: number;
	laptop: number;
	desktop: number;
	conflict: number;
	missing: number;
	excluded: number;
	bytes: number;
}
export interface CompareScope extends CompareCounts {
	key: string;
	name: string;
	selected: boolean;
	overlap: boolean;
}
export interface CompareReport extends CompareCounts {
	id: string;
	scopes: CompareScope[];
	skipped: number;
	errors: number;
	time: number;
}
export interface ComparePath {
	path: string;
	action: Exclude<keyof CompareCounts, "bytes"> | "error";
	laptop?: number;
	desktop?: number;
	problem?: string;
}
export type FolderStatus = {
	state:
		| "off"
		| "comparing"
		| "review"
		| "syncing"
		| "ready"
		| "paused"
		| "waiting"
		| "error";
	localId?: string;
	desktopId?: string;
	enabled: boolean;
	done: number;
	total: number;
	message?: string;
	report?: CompareReport;
};
export const emptyFolderStatus: FolderStatus = {
	state: "off",
	enabled: false,
	done: 0,
	total: 0,
};
export const syncCommand = z.discriminatedUnion("action", [
	z.object({ action: z.literal("share"), id: z.string().min(1).max(90) }),
	z.object({ action: z.literal("unshare") }),
	z.object({ action: z.literal("compare"), id: z.string().min(1).max(90) }),
	z.object({
		action: z.literal("enable"),
		review: z.string().max(64),
		selection: z.array(z.string().max(256)).min(1).max(4096),
	}),
	z.object({ action: z.literal("pause") }),
	z.object({ action: z.literal("refresh") }),
	z.object({
		action: z.literal("resolve"),
		review: z.string().max(64),
		path: z.string().max(1024),
		source: z.enum(["laptop", "desktop"]),
	}),
]);
export const inspectRequest = z.object({
	id: z.string().max(64),
	filter: z.enum(["attention", "changes", "all"]),
	scope: z.string().max(256).optional(),
	query: z.string().max(256),
	offset: z.number().int().min(0).max(500000),
});
export interface MovedSession {
	from: string;
	to: string;
	workspaceId: string;
	target: "laptop" | "desktop";
	title: string;
	at: number;
}
export interface HandoffProgress {
	id: string;
	key: string;
	target: "laptop" | "desktop";
	phase: "checking" | "transferring" | "opening" | "done" | "error";
	bytes: number;
	total: number;
	error?: string;
	result?: MovedSession;
}
export interface ContinuationState {
	folders: FolderStatus;
	workspaces: WorkspaceChoice[];
	host?: DeviceFeatures;
	handoff?: HandoffProgress;
	moved: MovedSession[];
	pending?: string;
	error?: string;
}
export const moveRequest = z
	.object({
		key: z.string().min(1).max(512),
		target: z.enum(["laptop", "desktop"]),
		workspaceId: z.string().min(1).max(90),
		expected: z
			.object({
				provider: z.string().max(20),
				workspaceId: z.string().max(90),
				sessionId: z.string().max(200).optional(),
			})
			.optional(),
	})
	.strict();
export type MoveRequest = z.infer<typeof moveRequest>;
export type FolderCommand = z.infer<typeof syncCommand>;
export type InspectRequest = z.infer<typeof inspectRequest>;
export const previewConflict = z
	.object({ review: z.string().length(64), path: z.string().min(1).max(1024) })
	.strict();
export type PreviewConflict = z.infer<typeof previewConflict>;
