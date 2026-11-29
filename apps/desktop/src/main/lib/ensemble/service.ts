import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { SUPERSET_HOME_DIR } from "../app-environment";
import { claudeSessionManager } from "../claude-session/session-manager";
import { resolveActiveConfigDir } from "../claude-session/transport";
import { codexSessionManager } from "../codex-session/session-manager";
import { listBridgeWorkspaceTargets } from "../mobile-bridge/workspace-targets";
import { sessionEvents } from "../notifications/session-events";
import { ensureSecureDir } from "../secure-file";
import { createAutopilotLauncher } from "./autopilot-launcher";
import { EnsembleEngine } from "./engine";
import { NativeEnsembleTransport } from "./native-transport";
import { EnsembleFileStorage } from "./storage";

let instance: EnsembleEngine | undefined;
export function ensembleService() {
	if (instance) return instance;
	const directory = join(SUPERSET_HOME_DIR, "ensemble");
	ensureSecureDir(directory);
	const engine = new EnsembleEngine(
		new EnsembleFileStorage(directory),
		new NativeEnsembleTransport(),
	);
	instance = engine;
	const wake = () => queueMicrotask(() => engine.wake());
	sessionEvents.on("change", wake);
	sessionEvents.on("bound", wake);
	engine.on("fault", (error: unknown) =>
		console.error("[ensemble] Coordinator paused by error", error),
	);
	// Backstop for process loss with no final native event. No transcript scans when idle.
	setInterval(() => {
		void engine
			.enforceDeadlines()
			.catch((error: unknown) =>
				console.error("[ensemble] Could not stop expired run", error),
			);
		if (engine.hasPendingWork()) engine.wake();
	}, 5_000).unref();
	return engine;
}

export async function createEnsembleSession(
	provider: "codex" | "claude",
	workspaceId: string,
) {
	const target = listBridgeWorkspaceTargets().find((w) => w.id === workspaceId);
	if (!target) throw new Error("Choose an existing GatedSpace workspace.");
	return openTeamSession(
		provider,
		workspaceId,
		target.cwd,
		`pane-${randomUUID()}`,
	);
}

async function openTeamSession(
	provider: "codex" | "claude",
	workspaceId: string,
	cwd: string,
	key: string,
	overnight = false,
) {
	if (provider === "codex") {
		const state = await codexSessionManager.start({
			skipAutoTitle: overnight,
			key,
			cwd,
			workspaceId,
		});
		if (state.error) throw new Error(state.error);
	} else
		claudeSessionManager.start(key, {
			skipAutoTitle: overnight,
			cwd,
			workspaceId,
			configDir: resolveActiveConfigDir(),
		});
	const session = (await ensembleService().transport.list()).find(
		(s) => s.provider === provider && s.key === key,
	);
	if (!session)
		throw new Error(
			"The new conversation is not available yet. Select it from the session list when ready.",
		);
	return session;
}

export const startAutopilot = createAutopilotLauncher({
	directory: join(SUPERSET_HOME_DIR, "autopilot"),
	engine: ensembleService,
	workspace: (id) => listBridgeWorkspaceTargets().find((w) => w.id === id),
	open: (provider, workspaceId, cwd, key) =>
		openTeamSession(provider, workspaceId, cwd, key, true),
	close: async (provider, key) => {
		if (provider === "codex") await codexSessionManager.close(key);
		else claudeSessionManager.stop(key);
	},
});
