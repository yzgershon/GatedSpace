import type { BrowserWindow } from "electron";
import { createOllamaRouter } from "main/lib/ollama/integration";
import { router } from "..";
import { createAgentAccountsRouter } from "./agent-accounts";
import { createAnalyticsRouter } from "./analytics";
import { createAuthRouter } from "./auth";
import { createAutoUpdateRouter } from "./auto-update";
import { createBrowserRouter } from "./browser/browser";
import { createBrowserHistoryRouter } from "./browser-history";
import { createBuildStatusRouter } from "./build-status";
import { createCacheRouter } from "./cache";
import { createChangesRouter } from "./changes";
import { createChatServiceRouter } from "./chat-service";
import { createClaudeCompactionRouter } from "./claude-compaction";
import { createClaudeSessionRouter } from "./claude-session";
import { createClaudeSessionsRouter } from "./claude-sessions";
import { createCodexSessionRouter } from "./codex-session";
import { createConfigRouter } from "./config";
import { createContinuityRouter } from "./continuity";
import { createDeviceRouter } from "./device";
import { createDiagnosticsRouter } from "./diagnostics";
import { createEnsembleRouter } from "./ensemble";
import { createExternalRouter } from "./external";
import { createFilesystemRouter } from "./filesystem";
import { createFlowDictationRouter } from "./flow-dictation";
import { createGeminiSessionRouter } from "./gemini-session";
import { createHostServiceCoordinatorRouter } from "./host-service-coordinator";
import { createKeyboardLayoutRouter } from "./keyboardLayout";
import { createLinkedDevicesRouter } from "./linked-devices";
import { createMenuRouter } from "./menu";
import { createMigrationRouter } from "./migration";
import { createMobileBridgeRouter } from "./mobile-bridge";
import { createNotificationsRouter } from "./notifications";
import { createPermissionsRouter } from "./permissions";
import { createPortsRouter } from "./ports";
import { createProjectsRouter } from "./projects";
import { createResourceMetricsRouter } from "./resource-metrics";
import { createRingtoneRouter } from "./ringtone";
import { createSessionNamesRouter } from "./session-names";
import { createSessionQueueRouter } from "./session-queue";
import { createSettingsRouter } from "./settings";
import { createSystemRouter } from "./system";
import { createTerminalRouter } from "./terminal";
import { createUiStateRouter } from "./ui-state";
import { createUsageRouter } from "./usage";
import { createWindowRouter } from "./window";
import { createWorkspacesRouter } from "./workspaces";

export const createAppRouter = (getWindow: () => BrowserWindow | null) => {
	return router({
		agentAccounts: createAgentAccountsRouter(),
		ensemble: createEnsembleRouter(),
		chatService: createChatServiceRouter(),
		claudeSessions: createClaudeSessionsRouter(),
		claudeSession: createClaudeSessionRouter(),
		claudeCompaction: createClaudeCompactionRouter(),
		codexSession: createCodexSessionRouter(),
		geminiSession: createGeminiSessionRouter(),
		ollama: createOllamaRouter(),
		linkedDevices: createLinkedDevicesRouter(),
		sessionQueue: createSessionQueueRouter(),
		flowDictation: createFlowDictationRouter(),
		sessionNames: createSessionNamesRouter(),
		analytics: createAnalyticsRouter(),
		browser: createBrowserRouter(),
		browserHistory: createBrowserHistoryRouter(),
		auth: createAuthRouter(),
		autoUpdate: createAutoUpdateRouter(),
		buildStatus: createBuildStatusRouter(),
		cache: createCacheRouter(),
		window: createWindowRouter(getWindow),
		projects: createProjectsRouter(getWindow),
		workspaces: createWorkspacesRouter(),
		terminal: createTerminalRouter(),
		changes: createChangesRouter(),
		filesystem: createFilesystemRouter(),
		notifications: createNotificationsRouter(getWindow),
		permissions: createPermissionsRouter(),
		ports: createPortsRouter(),
		resourceMetrics: createResourceMetricsRouter(),
		menu: createMenuRouter(),
		external: createExternalRouter(),
		settings: createSettingsRouter(),
		system: createSystemRouter(),
		config: createConfigRouter(),
		continuity: createContinuityRouter(),
		device: createDeviceRouter(),
		diagnostics: createDiagnosticsRouter(),
		mobileBridge: createMobileBridgeRouter(),
		uiState: createUiStateRouter(),
		usage: createUsageRouter(),
		ringtone: createRingtoneRouter(getWindow),
		hostServiceCoordinator: createHostServiceCoordinatorRouter(),
		keyboardLayout: createKeyboardLayoutRouter(),
		migration: createMigrationRouter(),
	});
};

export type AppRouter = ReturnType<typeof createAppRouter>;
