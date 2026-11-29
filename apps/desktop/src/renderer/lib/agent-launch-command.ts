import {
	GEMINI_TERMINAL,
	isLegacyGeminiCommand,
	isLegacyGeminiRecipe,
} from "@superset/shared/gemini-terminal";
import { parse } from "shell-quote";
import { joinCommandArgsWithEnv, parseLaunchCommandString } from "./argv";

export interface AgentLaunchConfig {
	id?: string;
	presetId?: string;
	command: string;
	args: string[];
	promptArgs?: string[];
	env?: Record<string, string>;
}

export interface AgentCommandPatch {
	command: string;
	args: string[];
	env: Record<string, string>;
}

interface LinkedPresetLaunch {
	agentId?: string;
	commands: string[];
}

function areEnvMapsEqual(
	left: Record<string, string>,
	right: Record<string, string>,
): boolean {
	const leftEntries = Object.entries(left);
	const rightEntries = Object.entries(right);
	if (leftEntries.length !== rightEntries.length) return false;
	return leftEntries.every(([key, value]) => right[key] === value);
}

function hasShellSyntax(commandText: string): boolean {
	return parse(commandText).some((token) => typeof token !== "string");
}

export function getAgentCommandText(agent: AgentLaunchConfig): string {
	if (agent.args.length === 0 && hasShellSyntax(agent.command)) {
		const envPrefix = joinCommandArgsWithEnv("", [], agent.env);
		return envPrefix ? `${envPrefix} ${agent.command}` : agent.command;
	}
	return joinCommandArgsWithEnv(agent.command, agent.args, agent.env);
}

export function parseAgentCommandText(commandText: string): AgentCommandPatch {
	const trimmed = commandText.trim();
	if (hasShellSyntax(trimmed)) {
		return { command: trimmed, args: [], env: {} };
	}
	return parseLaunchCommandString(commandText);
}

export function isAgentCommandPatchChanged(
	agent: AgentLaunchConfig,
	patch: AgentCommandPatch,
): boolean {
	return (
		patch.command !== agent.command ||
		patch.args.length !== agent.args.length ||
		patch.args.some((arg, index) => arg !== agent.args[index]) ||
		!areEnvMapsEqual(patch.env, agent.env ?? {})
	);
}

export function findLinkedAgent<TAgent extends AgentLaunchConfig>(
	agents: readonly TAgent[] | undefined,
	agentId: string | undefined,
): TAgent | null {
	if (!agents || !agentId) return null;
	return (
		agents.find((agent) => agent.id === agentId) ??
		agents.find((agent) => agent.presetId === agentId) ??
		null
	);
}

export function resolvePresetLaunchCommands(
	preset: LinkedPresetLaunch,
	agents: readonly AgentLaunchConfig[] | undefined,
): string[] {
	const linkedAgent = findLinkedAgent(agents, preset.agentId);
	if (linkedAgent?.command.trim()) {
		if (linkedAgent.presetId === "gemini" && isLegacyGeminiRecipe(linkedAgent))
			return [
				getAgentCommandText({
					...linkedAgent,
					command: GEMINI_TERMINAL,
					args: [],
				}),
			];
		return [getAgentCommandText(linkedAgent)];
	}
	if (preset.commands.length === 1 && isLegacyGeminiCommand(preset.commands[0]))
		return [GEMINI_TERMINAL];
	return preset.commands;
}
