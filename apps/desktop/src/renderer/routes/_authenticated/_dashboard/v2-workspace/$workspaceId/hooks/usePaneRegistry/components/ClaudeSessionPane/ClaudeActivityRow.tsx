import {
	FileText,
	FoldVertical,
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
import type {
	CompactionItem,
	ThinkingItem,
	ToolItem,
} from "shared/claude-session/timeline";
import { displayCommand } from "shared/codex-session/command";
import { claudeActivityType } from "./tool-folding";

function field(item: ToolItem, ...keys: string[]) {
	for (const key of keys) {
		const value = item.input[key];
		if (typeof value === "string" && value.trim()) return value;
	}
	return "";
}

/** Name the work from the tool request, including the actual shell command. */
function describeTool(item: ToolItem, running: boolean) {
	switch (claudeActivityType(item)) {
		case "commandExecution":
			return {
				icon: SquareTerminal,
				label: `${running ? "Running" : "Ran"} ${displayCommand(field(item, "command")) || item.name}`,
			};
		case "read":
			return {
				icon: FileText,
				label: `${running ? "Reading" : "Read"} ${field(item, "file_path", "notebook_path") || "file"}`,
			};
		case "fileChange":
			return {
				icon: Pencil,
				label: `${running ? "Editing" : "Edited"} ${field(item, "file_path", "notebook_path") || "file"}`,
			};
		case "search":
		case "toolSearch":
			return {
				icon: Search,
				label: `${running ? "Searching" : "Searched"} ${field(item, "pattern", "query") || (item.name === "ToolSearch" ? "tools" : "files")}`,
			};
		case "webSearch":
		case "webFetch":
			return {
				icon: Globe,
				label: [item.name, field(item, "query", "url")]
					.filter(Boolean)
					.join(" · "),
			};
		case "agent":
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
	item: ToolItem | ThinkingItem | CompactionItem;
	active: boolean;
	children?: ReactNode;
}) {
	if (item.kind === "compaction")
		return (
			<ActivityDisclosure
				icon={FoldVertical}
				label="Conversation compacted"
				running={false}
				meta={item.at !== undefined && <MessageTime at={item.at} />}
			>
				<p className="px-3 py-2 text-sm text-muted-foreground">
					Claude summarized the earlier conversation to make room for new
					messages.
				</p>
			</ActivityDisclosure>
		);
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
