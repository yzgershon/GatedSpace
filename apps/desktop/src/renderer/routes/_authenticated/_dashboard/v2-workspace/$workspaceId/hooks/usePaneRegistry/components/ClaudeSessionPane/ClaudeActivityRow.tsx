import {
	FileText,
	Globe,
	ListChecks,
	Pencil,
	Search,
	SquareTerminal,
	Users,
	Wrench,
} from "lucide-react";
import type { ReactNode } from "react";
import { ActivityDetails } from "renderer/components/CodexSession/components/CodexTranscript/components/ActivityDetails/ActivityDetails";
import { ActivityDisclosure } from "renderer/components/SessionConversation/ActivityDisclosure";
import { MessageTime } from "renderer/components/SessionConversation/ConversationMessage";
import type { ThinkingItem, ToolItem } from "shared/claude-session/timeline";
import { displayCommand } from "shared/codex-session/command";

function field(item: ToolItem, ...keys: string[]) {
	for (const key of keys) {
		const value = item.input[key];
		if (typeof value === "string" && value.trim()) return value;
	}
	return "";
}

/** Name the work from the tool request, including the actual shell command. */
function describeTool(item: ToolItem, running: boolean) {
	switch (item.name) {
		case "Bash":
		case "PowerShell":
			return {
				icon: SquareTerminal,
				label: `${running ? "Running" : "Ran"} ${displayCommand(field(item, "command")) || item.name}`,
			};
		case "Read":
		case "NotebookRead":
			return {
				icon: FileText,
				label: `${running ? "Reading" : "Read"} ${field(item, "file_path", "notebook_path") || "file"}`,
			};
		case "Write":
		case "Edit":
		case "MultiEdit":
		case "NotebookEdit":
			return {
				icon: Pencil,
				label: `${running ? "Editing" : "Edited"} ${field(item, "file_path", "notebook_path") || "file"}`,
			};
		case "Glob":
		case "Grep":
		case "ToolSearch":
			return {
				icon: Search,
				label: `${running ? "Searching" : "Searched"} ${field(item, "pattern", "query") || (item.name === "ToolSearch" ? "tools" : "files")}`,
			};
		case "WebSearch":
		case "WebFetch":
			return {
				icon: Globe,
				label: [item.name, field(item, "query", "url")]
					.filter(Boolean)
					.join(" · "),
			};
		case "Task":
		case "Agent":
			return { icon: Users, label: field(item, "description") || item.name };
		default: {
			const name = item.name.split("__").at(-1) || item.name;
			return {
				icon: name.startsWith("browser_") ? Globe : Wrench,
				label: name,
			};
		}
	}
}

function ToolDetails({ item, running }: { item: ToolItem; running: boolean }) {
	const command =
		item.name === "Bash" || item.name === "PowerShell"
			? field(item, "command")
			: "";
	return (
		<ActivityDetails
			item={{
				command,
				input:
					!command && Object.keys(item.input).length
						? JSON.stringify(item.input, null, 2)
						: undefined,
				text: item.output ?? "",
			}}
			running={running}
		/>
	);
}

export function ClaudeActivityRow({
	item,
	active,
	children,
}: {
	item: ToolItem | ThinkingItem;
	active: boolean;
	children?: ReactNode;
}) {
	if (item.kind === "thinking") {
		if (!item.text.trim()) return null;
		return (
			<ActivityDisclosure icon={ListChecks} label="Thinking" running={false}>
				<ActivityDetails
					item={{ activityType: "reasoning", text: item.text }}
					running={false}
				/>
			</ActivityDisclosure>
		);
	}
	const running = active && item.status === "running";
	const { icon, label } = describeTool(item, running);
	return (
		<ActivityDisclosure
			icon={icon}
			label={item.status === "interrupted" ? `${item.name} interrupted` : label}
			running={running}
			failed={item.status === "error" ? "Failed" : undefined}
			meta={item.at !== undefined && <MessageTime at={item.at} />}
		>
			<ToolDetails item={item} running={running} />
			{children}
		</ActivityDisclosure>
	);
}
