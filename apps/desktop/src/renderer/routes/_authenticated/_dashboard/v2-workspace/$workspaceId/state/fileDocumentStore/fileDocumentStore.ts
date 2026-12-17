import type { workspaceTrpc } from "@superset/workspace-client";
import type { FsWatchEvent } from "@superset/workspace-fs/client";
import { normalizeComparablePath } from "shared/absolute-paths";
import { isImageFile, isVideoFile } from "shared/file-types";
import type {
	ConflictResolution,
	ConflictState,
	ContentState,
	SaveResult,
	SharedFileDocument,
} from "./types";

type WorkspaceTrpcClient = ReturnType<typeof workspaceTrpc.createClient>;

interface PendingSave {
	value: string;
	result: Promise<SaveResult>;
}

interface DocumentEntry {
	id: string;
	workspaceId: string;
	absolutePath: string;
	trpcClient: WorkspaceTrpcClient;
	content: ContentState;
	savedContentText: string | null;
	pendingSave: PendingSave | null;
	saveError: Error | null;
	conflict: ConflictState | null;
	orphaned: boolean;
	hasExternalChange: boolean;
	isBinary: boolean | null;
	byteSize: number | null;
	refCount: number;
	readGeneration: number;
	version: number;
	subscribers: Set<() => void>;
}

const DEFAULT_MAX_BYTES = 10 * 1024 * 1024;
const BINARY_CHECK_SIZE = 8192;

const entries = new Map<string, DocumentEntry>();

function key(workspaceId: string, absolutePath: string): string {
	// The file tree joins names with "/" even on Windows. Watch events use
	// native separators. Preserve literal backslashes in POSIX file names.
	const path = /^(?:[a-z]:[\\/]|\\\\)/i.test(absolutePath)
		? normalizeComparablePath(absolutePath)
		: absolutePath;
	return `${workspaceId}:${path}`;
}

function notify(entry: DocumentEntry): void {
	entry.version += 1;
	for (const listener of entry.subscribers) {
		listener();
	}
}

function computeDirty(entry: DocumentEntry): boolean {
	if (entry.content.kind !== "text") return false;
	// Undoing to the previous disk value during a write is itself an edit.
	if (entry.pendingSave) return true;
	if (entry.savedContentText === null) return false;
	return entry.content.value !== entry.savedContentText;
}

function resetForLoad(entry: DocumentEntry): void {
	entry.content = { kind: "loading" };
	entry.savedContentText = null;
	entry.conflict = null;
	entry.hasExternalChange = false;
	entry.saveError = null;
}

function isBinaryText(content: string): boolean {
	const checkLength = Math.min(content.length, BINARY_CHECK_SIZE);
	for (let i = 0; i < checkLength; i += 1) {
		if (content.charCodeAt(i) === 0) {
			return true;
		}
	}
	return false;
}

function decodeBase64(value: string): Uint8Array {
	if (typeof Buffer !== "undefined") {
		return new Uint8Array(Buffer.from(value, "base64"));
	}
	const binary = atob(value);
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i += 1) {
		bytes[i] = binary.charCodeAt(i);
	}
	return bytes;
}

function toBytes(value: string | Uint8Array): Uint8Array {
	return typeof value === "string" ? decodeBase64(value) : value;
}

async function loadEntry(
	entry: DocumentEntry,
	options: { unlimited?: boolean; replaceDraft?: boolean } = {},
): Promise<void> {
	const read = ++entry.readGeneration;
	const client = entry.trpcClient;
	const readAsBinary =
		isImageFile(entry.absolutePath) || isVideoFile(entry.absolutePath);
	const maxBytes = options.unlimited ? undefined : DEFAULT_MAX_BYTES;
	try {
		const result = await client.filesystem.readFile.query({
			workspaceId: entry.workspaceId,
			absolutePath: entry.absolutePath,
			encoding: readAsBinary ? undefined : "utf-8",
			maxBytes,
		});

		// A keystroke, a save, a rename, or a newer read can win the race
		// while the desktop is answering. Never install that stale result.
		if (read !== entry.readGeneration) return;
		if (
			options.replaceDraft &&
			(result.exceededLimit || result.kind !== "text")
		)
			throw new Error("The updated file cannot be opened as text.");
		entry.conflict = null;
		entry.saveError = null;
		entry.byteSize = result.byteLength;
		entry.isBinary = readAsBinary ? true : entry.isBinary;
		entry.orphaned = false;
		entry.hasExternalChange = false;

		if (result.exceededLimit) {
			entry.content = { kind: "too-large" };
			notify(entry);
			return;
		}

		if (result.kind === "bytes") {
			entry.isBinary = true;
			entry.content = {
				kind: "bytes",
				value: toBytes(result.content),
				revision: result.revision,
			};
			notify(entry);
			return;
		}

		entry.isBinary = isBinaryText(result.content);
		entry.content = {
			kind: "text",
			value: result.content,
			revision: result.revision,
		};
		entry.savedContentText = result.content;
		notify(entry);
	} catch (error) {
		if (read !== entry.readGeneration) return;
		if (options.replaceDraft) throw error;
		const isNotFound = isEnoentLikeError(error);
		if (entry.content.kind === "text" || entry.content.kind === "bytes") {
			// A failed background refresh should leave the open buffer readable.
			if (isNotFound) entry.orphaned = true;
			entry.hasExternalChange = true;
			notify(entry);
			return;
		}
		entry.content = isNotFound
			? { kind: "not-found" }
			: { kind: "error", error: error as Error };
		notify(entry);
	}
}

function isEnoentLikeError(error: unknown): boolean {
	if (!error) return false;
	const message =
		error instanceof Error ? error.message.toLowerCase() : String(error);
	return (
		message.includes("enoent") ||
		message.includes("no such file") ||
		message.includes("not found")
	);
}

async function fetchCurrentDiskContent(
	entry: DocumentEntry,
): Promise<string | null> {
	if (entry.isBinary) return null;
	const client = entry.trpcClient;
	try {
		const result = await client.filesystem.readFile.query({
			workspaceId: entry.workspaceId,
			absolutePath: entry.absolutePath,
			encoding: "utf-8",
			maxBytes: DEFAULT_MAX_BYTES,
		});
		if (result.kind !== "text" || result.exceededLimit) return null;
		if (isBinaryText(result.content)) return null;
		return result.content;
	} catch {
		return null;
	}
}

async function writeDraft(
	entry: DocumentEntry,
	batch: PendingSave,
	absolutePath: string,
	revision: string | undefined,
): Promise<SaveResult> {
	const assertSameFile = () => {
		if (entry.absolutePath !== absolutePath || entry.orphaned) {
			throw new Error(
				"The file moved or was deleted. Check the file before saving again.",
			);
		}
	};
	try {
		for (;;) {
			assertSameFile();
			const content = batch.value;
			const result = await entry.trpcClient.filesystem.writeFile.mutate({
				workspaceId: entry.workspaceId,
				absolutePath,
				content,
				encoding: "utf-8",
				precondition: revision ? { ifMatch: revision } : undefined,
			});
			assertSameFile();
			if (!result.ok) {
				if (result.reason === "conflict") {
					const diskContent = await fetchCurrentDiskContent(entry);
					assertSameFile();
					entry.conflict = { diskContent };
					entry.hasExternalChange = true;
					return { status: "conflict", diskContent };
				}
				return { status: result.reason };
			}

			revision = result.revision;
			if (entry.content.kind === "text") {
				entry.content = { ...entry.content, revision };
			}
			entry.savedContentText = content;
			entry.conflict = null;
			if (batch.value === content) {
				return { status: "saved", revision };
			}
			// Only an explicit Save can change batch.value. Never replay a
			// failed request or include keystrokes made after the last Save.
		}
	} catch (error) {
		entry.saveError = error as Error;
		return { status: "error", error: error as Error };
	} finally {
		entry.pendingSave = null;
		notify(entry);
		// A host edit can arrive while its prior write is being acknowledged.
		if (
			entry.hasExternalChange &&
			!entry.saveError &&
			!entry.conflict &&
			!entry.orphaned &&
			!computeDirty(entry)
		) {
			void loadEntry(entry);
		}
	}
}

function createHandle(entry: DocumentEntry): SharedFileDocument {
	return {
		get id() {
			return entry.id;
		},
		get workspaceId() {
			return entry.workspaceId;
		},
		get absolutePath() {
			return entry.absolutePath;
		},
		get content() {
			return entry.content;
		},
		get dirty() {
			return computeDirty(entry);
		},
		get pendingSave() {
			return entry.pendingSave !== null;
		},
		get saveError() {
			return entry.saveError;
		},
		get conflict() {
			return entry.conflict;
		},
		get orphaned() {
			return entry.orphaned;
		},
		get hasExternalChange() {
			return entry.hasExternalChange;
		},
		get isBinary() {
			return entry.isBinary;
		},
		get byteSize() {
			return entry.byteSize;
		},
		setContent(next) {
			if (entry.content.kind !== "text") return;
			if (entry.content.value === next) return;
			entry.readGeneration++;
			entry.content = { ...entry.content, value: next };
			notify(entry);
		},
		async save(opts): Promise<SaveResult> {
			if (entry.content.kind !== "text") {
				return {
					status: "error",
					error: new Error("Cannot save non-text content"),
				};
			}
			if (entry.pendingSave) {
				entry.pendingSave.value = entry.content.value;
				return entry.pendingSave.result;
			}
			const { absolutePath } = entry;
			const revision = opts?.force ? undefined : entry.content.revision;
			const batch: PendingSave = {
				value: entry.content.value,
				result: Promise.resolve().then(() =>
					writeDraft(entry, batch, absolutePath, revision),
				),
			};
			entry.readGeneration++;
			entry.pendingSave = batch;
			entry.saveError = null;
			notify(entry);
			return batch.result;
		},
		async reload() {
			if (entry.pendingSave) await entry.pendingSave.result;
			resetForLoad(entry);
			notify(entry);
			await loadEntry(entry);
		},
		async loadUnlimited() {
			resetForLoad(entry);
			notify(entry);
			await loadEntry(entry, { unlimited: true });
		},
		async resolveConflict(choice: ConflictResolution) {
			if (!entry.conflict) return;
			if (choice === "reload") {
				// Keep the local draft until the replacement has arrived.
				await loadEntry(entry, { replaceDraft: true });
				return;
			}
			if (choice === "overwrite") {
				entry.conflict = null;
				notify(entry);
				await this.save({ force: true });
				return;
			}
			// keep — dismiss the dialog; buffer stays dirty against stale revision
			entry.conflict = null;
			notify(entry);
		},
		clearSaveError() {
			if (entry.saveError === null) return;
			entry.saveError = null;
			notify(entry);
		},
		subscribe(listener) {
			entry.subscribers.add(listener);
			return () => {
				entry.subscribers.delete(listener);
			};
		},
		getVersion() {
			return entry.version;
		},
	};
}

export function acquireDocument(
	workspaceId: string,
	absolutePath: string,
	trpcClient: WorkspaceTrpcClient,
	{ deferLoad = false }: { deferLoad?: boolean } = {},
): SharedFileDocument {
	const k = key(workspaceId, absolutePath);
	let entry = entries.get(k);
	if (!entry) {
		entry = {
			id: crypto.randomUUID(),
			workspaceId,
			absolutePath,
			trpcClient,
			content: { kind: "loading" },
			savedContentText: null,
			pendingSave: null,
			saveError: null,
			conflict: null,
			orphaned: false,
			hasExternalChange: false,
			isBinary: null,
			byteSize: null,
			refCount: 0,
			readGeneration: 0,
			version: 0,
			subscribers: new Set(),
		};
		entries.set(k, entry);
		if (!deferLoad) void loadEntry(entry);
	}
	entry.refCount += 1;
	return createHandle(entry);
}

export function releaseDocument(
	workspaceId: string,
	absolutePath: string,
): void {
	const k = key(workspaceId, absolutePath);
	const entry = entries.get(k);
	if (!entry) return;
	entry.refCount -= 1;
	if (entry.refCount <= 0 && !computeDirty(entry) && !entry.orphaned) {
		entries.delete(k);
	}
}

export function getDocument(
	workspaceId: string,
	absolutePath: string,
): SharedFileDocument | null {
	const entry = entries.get(key(workspaceId, absolutePath));
	if (!entry) return null;
	return createHandle(entry);
}

/** File watches cannot replay changes made while the link was down. Only
 * reread open, clean documents. Dirty buffers retain their revision for the
 * next conditional save, even if another computer wrote the file meanwhile. */
export function refreshWorkspaceDocuments(workspaceId: string) {
	for (const entry of entries.values()) {
		if (entry.workspaceId !== workspaceId || entry.refCount <= 0) continue;
		if (!computeDirty(entry) && !entry.pendingSave) void loadEntry(entry);
	}
}

/**
 * Reacts to a workspace file-system event. Called by FileDocumentStoreProvider
 * from its `useWorkspaceEvent("fs:events", ...)` subscription.
 *
 * The @parcel/watcher layer under `packages/workspace-fs/src/watch.ts` already
 * coalesces rapid-fire events and pairs delete+create sequences into rename
 * events, so a "delete" event here is a real delete — no additional debounce
 * is required.
 */
export function dispatchFsEvent(
	workspaceId: string,
	event: FsWatchEvent,
): void {
	if (event.kind === "overflow") {
		refreshWorkspaceDocuments(workspaceId);
		return;
	}
	const changed = key(workspaceId, event.absolutePath);
	const renamedFrom =
		event.kind === "rename" && event.oldAbsolutePath
			? key(workspaceId, event.oldAbsolutePath)
			: null;
	// Snapshot before iterating — the rename branch below does entries.delete +
	// entries.set on the same map, and JS Map iterators visit keys inserted
	// mid-iteration, which would revisit the same entry and loop forever.
	for (const entry of Array.from(entries.values())) {
		if (entry.workspaceId !== workspaceId) continue;
		const current = key(workspaceId, entry.absolutePath);
		if (changed !== current && renamedFrom !== current) continue;

		if (event.kind === "delete") {
			entry.readGeneration++;
			entry.orphaned = true;
			notify(entry);
			continue;
		}

		if (renamedFrom === current && changed !== current) {
			entry.readGeneration++;
			// A replace-by-rename may target another editor with a draft.
			// Leave that editor in charge of the destination.
			if (entries.has(changed)) {
				entry.orphaned = true;
				notify(entry);
				continue;
			}
			entries.delete(current);
			entry.absolutePath = event.absolutePath;
			entries.set(changed, entry);
			notify(entry);
		}
		entry.orphaned = false;
		if (computeDirty(entry) || entry.pendingSave) {
			entry.hasExternalChange = true;
			notify(entry);
		} else {
			void loadEntry(entry);
		}
	}
}
