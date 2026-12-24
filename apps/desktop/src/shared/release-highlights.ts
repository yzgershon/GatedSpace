/** Append a release entry when preparing an installer. Never describe previews
 * or unfinished features here: this content ships in public and personal apps. */
export const RELEASE_HIGHLIGHTS = [
	{
		version: "1.18.57",
		title: "A workspace that stays the way you left it",
		changes: [
			{
				title: "Claude models stay current",
				detail:
					"The model picker reads available models from your installed Claude runtime, so newly supported models can appear without another GatedSpace update.",
			},
			{
				title: "Every tab has its own layout",
				detail:
					"Resize or arrange panes independently. Wider divider targets and fewer updates during dragging keep resizing responsive.",
			},
			{
				title: "Status rings know when you have caught up",
				detail:
					"Opening a tab clears its completed and failed notices. Questions stay highlighted until answered; running sessions stay yellow.",
			},
			{
				title: "Files attach from the picker or a drop",
				detail:
					"Attach up to 20 images, 5 MB each. Add local documents, source files, or archives as file references with + or drag and drop. The composer waits for attachments to finish before sending.",
			},
		],
	},
	{
		version: "1.18.58",
		title: "Find your place faster",
		changes: [
			{
				title: "More room for your sessions",
				detail:
					"A wider, centered tab rail shows more sessions. Hover names appear beneath stationary tabs. Context counters stay visible in narrow panes, and the build button uses a compact progress ring.",
			},
			{
				title: "Search by what you remember",
				detail:
					"Find files by name or words without typing their full path. Recent sessions can search conversation content, show more rows, and take you straight to a session that is already open.",
			},
			{
				title: "Recognizable browser tabs",
				detail:
					"Website favicons stay with your tabs across reloads and restarts. Closing a tab keeps its neighbor in view. The cleaner address bar includes a working Open in Chrome button for websites and saved previews.",
			},
		],
	},
	{
		version: "1.18.59",
		title: "Your sessions, at a glance",
		changes: [
			{
				title: "Compact tabs with a preview",
				detail:
					"The floating rail fits your tabs, with larger agent icons, a subtle hover lift, and one compact thumbnail of the last viewed tab. Matching pink edges add a soft glow to the rail and composers.",
			},
			{
				title: "Live code is working again",
				detail:
					"Live code follows your session's actual folder, merges duplicate file paths, and keeps readable code available during reconnects. File icons, colored diffs, wrap controls, and smoother resizing make changes easier to follow.",
			},
			{
				title: "Preferences that stay yours",
				detail:
					"Codex model, effort, and Fast mode are remembered when you return to a conversation. Recent-session rows can be dragged directly, leaving more room for their names.",
			},
		],
	},
	{
		version: "1.18.60",
		title: "Speak, open, and pick up where you left off",
		changes: [
			{
				title: "Voice typing is built in",
				detail:
					"Flow dictation is included on Windows ARM64 and x64. Use the microphone in a Claude or Codex composer to turn speech into text locally, with no separate app, account, or first-run download.",
			},
			{
				title: "File links open correctly",
				detail:
					"Pink, underlined file links work in Claude and Codex replies, including Windows paths with spaces and source-line references.",
			},
			{
				title: "Long Claude conversations return intact",
				detail:
					"Restoring a conversation now reads past large image and internal request records so they no longer hide the earlier discussion.",
			},
		],
	},
	{
		version: "1.18.61",
		title: "A calmer workspace, easier to write in",
		changes: [
			{
				title: "Focus is easier to see",
				detail:
					"Codex panes use the blue from their icon. Only the focused pane highlights its composer, keeping the rest of your workspace quiet.",
			},
			{
				title: "Tab names fit properly",
				detail:
					"Selected names show up to 15 characters before an ellipsis, including at larger display scales. Tighter spacing and a subtle hover keep tab targets steady.",
			},
			{
				title: "Attachments stay within reach",
				detail:
					"Shorter image cards stay inside your composer. Scroll across all your attachments with a mouse wheel or trackpad, even in narrow panes.",
			},
			{
				title: "Autocorrect, without another service",
				detail:
					"Common English typos are corrected locally while you type. Press Backspace immediately or Ctrl+Z to undo. Turn autocorrect off in Settings, General.",
			},
		],
	},
	{
		version: "1.18.62",
		title: "Better together, at any size",
		changes: [
			{
				title: "Bring sessions into one tab",
				detail:
					"Drag a floating tab into another session to combine their panes. Dropping into an expanded pane now reveals the whole group instead of hiding the incoming sessions.",
			},
			{
				title: "Rounded panes, even at their smallest",
				detail:
					"Pane frames keep their rounded corners when resized to the minimum width or height, including at larger display scales.",
			},
			{
				title: "A quieter rail and closer previews",
				detail:
					"The floating rail has a subtle gray border. Hover previews fit their thumbnail without empty side gutters, with the agent icon and tab name centered above it.",
			},
		],
	},
	{
		version: "1.18.63",
		title: "An easier start, smoother long conversations",
		changes: [
			{
				title: "A guide through your first workspace",
				detail:
					"Getting started walks you through your GatedSpace account, agent sign-in, project folder, and first session. Install missing agents from the app and return to the guide whenever you need it.",
			},
			{
				title: "Reliable local projects and account setup",
				detail:
					"Local projects open without requiring cloud services. Account settings clearly separate your GatedSpace connection from Claude and Codex sign-ins, and newly installed agents become available without restarting.",
			},
			{
				title: "Computer control prepares its own tools",
				detail:
					"When you enable computer control, GatedSpace can prepare its required runtime automatically. Progress, cancellation, and retry stay in the app, with no manual terminal setup.",
			},
			{
				title: "Long Claude sessions resize more smoothly",
				detail:
					"Recent messages display first, with Load earlier messages at the top for older history. Claude keeps its full session context and saved conversation; this does not compact or delete anything.",
			},
		],
	},
	{
		version: "1.18.64",
		title: "Answer questions without interrupting your work",
		changes: [
			{
				title: "Answer Claude's clarifying questions",
				detail:
					"Choose an option, select multiple answers, or type your own response. Send answer delivers your answers to Claude instead of treating the question as a tool permission.",
			},
			{
				title: "Dismiss a question or send a new direction",
				detail:
					"Claude and Codex questions have a Dismiss question action. You can also send a new direction from the main composer while a question is waiting. Dismissing never grants tool permission.",
			},
			{
				title: "Keep working across panes",
				detail:
					"Questions no longer pull focus away while you type or paste in another pane. Queued messages can be sent during a pending question, and failed Claude sends preserve your draft and attachments.",
			},
		],
	},
	{
		version: "1.18.65",
		title: "A clearer, faster GatedSpace on your phone",
		changes: [
			{
				title: "Readable conversations and accurate progress",
				detail:
					"Mobile replies display formatted text, with command code behind expandable details. Recent messages load first, earlier history stays available, and finished Claude turns stop showing as working.",
			},
			{
				title: "Photos that attach and preview",
				detail:
					"Attach up to 20 images, 5 MB each, with visible preparation and previews. Large-image validation, retry feedback, and the phone keyboard layout are repaired. The Home Screen app uses the GatedSpace logo.",
			},
			{
				title: "Answer questions from your phone",
				detail:
					"Claude and Codex question controls support answers and dismissal. Background updates preserve your selected choices, typed answers, and focus.",
			},
			{
				title: "Recover model selections and close split previews",
				detail:
					"Refresh available Codex models and recover from an unavailable selection while keeping your reasoning preference. Each split browser pane now has its own close button, so the other pane stays open.",
			},
		],
	},
	{
		version: "1.18.66",
		title: "Meet GatedDuet",
		changes: [
			{
				title: "A calmer mobile conversation",
				detail:
					"GatedDuet replaces the mobile companion with quieter reply bubbles, a compact navigation dock, and a recent-session menu. Tool traces and repeated message labels stay out of the conversation.",
			},
			{
				title: "Keep directing your agents",
				detail:
					"Send messages and photos while Claude or Codex is working. Mobile messages steer the active turn, and switching conversations preserves your drafts.",
			},
			{
				title: "Tasks, saved work, and themes",
				detail:
					"Organize conversations into channels, track tasks, and save useful replies from the conversation menu. Choose a theme, text size, and motion preference in the new settings sheet.",
			},
		],
	},
	{
		version: "1.18.67",
		title: "Return straight to your workspace",
		changes: [
			{
				title: "Reliable session restoration",
				detail:
					"Large profile pictures no longer interrupt sign-in. Your personal installation remembers its workspace so temporary local-service failures do not send you back to the welcome screen. Signing out clears the saved identity.",
			},
		],
	},
	{
		version: "1.18.68",
		title: "Clearer recovery and computer control",
		changes: [
			{
				title: "Pick up when your usage resets",
				detail:
					"Claude and Codex both mark usage-limited sessions red. Continue session explains how to resume the same conversation, and Auto-continue at reset can make one attempt when your allowance returns while GatedSpace stays open.",
			},
			{
				title: "See computer control at work",
				detail:
					"A glowing GatedSpace cursor marker and softer screen-edge glow show when desktop control is active. The compact toolbar adds Return to session and shortcuts beside Stop, with fewer duplicate captures and clearer approval status.",
			},
			{
				title: "Quieter updates, useful details",
				detail:
					"Automatic Claude effort confirmations stay out of your conversation. What's New now presents compact illustrated cards, keyboard navigation, and more detail when you want it.",
			},
		],
	},
	{
		version: "1.18.69",
		title: "More room, smaller downloads",
		changes: [
			{
				title: "A more compact workspace sidebar",
				detail:
					"Dev and its local checkout share one header. Single-session tabs use one row; multi-session tabs expand only when you need them. Click the workspace name to open it, or use the separate arrow to fold its sessions.",
			},
			{
				title: "Your latest workspace, within reach",
				detail:
					"The sidebar can keep recently opened workspaces at the top while preserving pinned projects. Change Most recently used workspace first in Appearance settings to return to your manual order.",
			},
			{
				title: "Smaller installers, the same built-in tools",
				detail:
					"Duplicate tools, development maps, and unused build files have been removed from Windows installers. Agent runtimes, bundled Git, voice typing, and native integrations are still included and verified.",
			},
		],
	},
	{
		version: "1.18.70",
		title: "Claude conversations and Overnight Mode",
		changes: [
			{
				title: "Choose how Claude conversations look",
				detail:
					"Conversation view groups completed tool activity between messages. Choose Editor in Appearance to see each step inline. Both layouts show one recovery card when you reach a usage limit.",
			},
			{
				title: "Use Claude’s session controls",
				detail:
					"Fast mode waits for confirmation from Claude Code. Claude can also use GatedSpace’s desktop controls with the permissions you give that pane.",
			},
			{
				title: "Run a maintenance task with Overnight Mode",
				detail:
					"In Flock, open Overnight Mode, choose a Git workspace, and set a goal and stopping limits. Agents work in a separate checkout. Review their changes and verification results in the run report.",
			},
		],
	},
	{
		version: "1.18.71",
		title: "Overnight Mode and Claude conversations",
		changes: [
			{
				title: "Set up an overnight run in Flock",
				detail:
					"Choose a workspace, assign your team and set a stopping point in the redesigned Overnight Mode panel. The setup and review screens fit narrow panes, too.",
			},
			{
				title: "Follow Claude as it works",
				detail:
					"Conversation view shows tool calls and commands between replies. A live Claude indicator tracks elapsed time above the composer, and messages keep their timestamps.",
			},
		],
	},
	{
		version: "1.18.72",
		title: "Pick up a stopped Claude response",
		changes: [
			{
				title: "Continue in the same conversation",
				detail:
					"After you stop a response, type a new direction or choose Continue session. Claude picks up with the same account, settings, and conversation history.",
			},
			{
				title: "See what actually stopped",
				detail:
					"Conversation and Editor mark unfinished tools as interrupted. Usage limits show the reset controls, and sign-in and installation prompts appear when those actions are needed.",
			},
		],
	},
	{
		version: "1.18.73",
		title: "Gemini panes and Claude’s working star",
		changes: [
			{
				title: "Open Gemini as a session",
				detail:
					"Choose Gemini in a local workspace to open a conversation or a terminal. The pane uses your Google sign-in and shows the models and thinking options available to your account.",
			},
			{
				title: "See when Claude is working",
				detail:
					"An orange star changes shape beside the typed activity label. Switch panes or layouts and the timer still counts from the start of that turn.",
			},
		],
	},
	{
		version: "1.18.74",
		title: "Local models with Ollama",
		changes: [
			{
				title: "Chat with a model on your computer",
				detail:
					"Open Ollama in a local workspace. Choose a model by family and parameter size, see its download size, and attach images to conversations with a vision model.",
			},
			{
				title: "Choose a model in any agent pane",
				detail:
					"Codex, Claude, and Gemini now share a model picker with shorter model names. The default Codex account shows the email from your local sign-in.",
			},
			{
				title: "Reach your workspaces faster",
				detail:
					"The workspace list starts directly beneath search, giving your projects and sessions more room in the sidebar.",
			},
		],
	},
	{
		version: "1.18.75",
		title: "Expandable activity in Claude conversations",
		changes: [
			{
				title: "See what Claude ran",
				detail:
					"In Conversation layout, reasoning, file reads, commands and tools share one expandable row between replies. Open it to see individual steps, timestamps, output and file changes.",
			},
		],
	},
	{
		version: "1.18.76",
		title: "Account-wide Claude usage",
		changes: [
			{
				title: "See your full weekly allowance",
				detail:
					"The weekly meter shows the percentage used across all Claude models and when that allowance resets. A usage refresh corrects older readings that showed only Fable.",
			},
		],
	},
	{
		version: "1.18.77",
		title: "Reliable Ollama tabs",
		changes: [
			{
				title: "Open Ollama and pick up where you left off",
				detail:
					"Ollama connects to the desktop when you open or restore its tab. If a pane fails to load, you can retry or close it and keep working in your other sessions.",
			},
			{
				title: "See when context is compacting",
				detail:
					"Claude and Codex show Compacting in their live activity. You can expand the activity later to see when it happened.",
			},
		],
	},
	{
		version: "1.18.78",
		title: "Astra 6.3 in Codex",
		changes: [
			{
				title: "Start new panes with Astra 6.3",
				detail:
					"New Codex panes use Astra 6.3 when your account offers it. Reopening a conversation keeps the model you chose for it.",
			},
		],
	},
	{
		version: "1.18.79",
		title: "Claude usage in the sidebar",
		changes: [
			{
				title: "A clearer usage meter",
				detail:
					"The sidebar refreshes Claude usage as you work. When the five-hour reading expires, it shows the weekly total if available. An expired reading no longer appears as 0%.",
			},
		],
	},
	{
		version: "1.18.80",
		title: "Linked computers",
		changes: [
			{
				title: "Use your desktop from your laptop",
				detail:
					"Run agents on your desktop and follow their work from your laptop. With Tailscale connected on both PCs, choose Allow pairing on the desktop and Find a desktop on the laptop.",
				action: "linked-computers",
			},
		],
	},
	{
		version: "1.18.81",
		title: "A clearer view across computers",
		changes: [
			{
				title: "See where you’re working",
				detail:
					"Linked projects show the computer name and a teal edge. A dashed edge marks an offline desktop. Connection status and Desktop sessions now sit beside your tabs.",
				action: "linked-computers",
			},
			{
				title: "Rename work on your desktop",
				detail:
					"Right-click a linked project, workspace or agent session, or press F2. The new name appears on both computers. Update both apps to use this feature.",
			},
			{
				title: "See screenshots in the conversation",
				detail:
					"Agent replies can show images saved in the workspace. Click a screenshot to open a larger view.",
			},
		],
	},
	{
		version: "1.18.82",
		title: "Pick up where you left off",
		changes: [
			{
				title: "Continue on either computer",
				detail:
					"Right-click an idle Codex, Claude or Ollama session and choose the other computer. Pick a workspace to move the conversation. The original stays read-only.",
				action: "linked-computers",
			},
			{
				title: "Keep selected projects in sync",
				detail:
					"Update both computers, then open Linked computers. Share a folder from the desktop, compare it on the laptop and choose which projects to sync automatically.",
			},
			{
				title: "Review conflicting edits",
				detail:
					"When both copies change, compare the text before choosing a version. Deleting a file on one computer leaves the other copy in place.",
			},
		],
	},
	{
		version: "1.18.83",
		title: "See desktop previews on your laptop",
		changes: [
			{
				title: "Follow a preview across computers",
				detail:
					"Update both computers. When Codex or Claude opens a browser preview on your desktop, the same tab appears beside the linked session on your laptop.",
				action: "linked-computers",
			},
			{
				title: "Return to a page",
				detail:
					"Open Desktop sessions and choose a preview to click, scroll or refresh. Closing the laptop view leaves the desktop tab open.",
			},
			{
				title: "Change session permissions",
				detail:
					"Once the linked session is idle, open Permissions beside the microphone. To grant Full access, confirm the computer and session on your laptop.",
			},
		],
	},
	{
		version: "1.18.84",
		title: "Large conversations on linked computers",
		changes: [
			{
				title: "Reopen long desktop sessions",
				detail:
					"Update both computers, then open the same session on your laptop. GatedSpace transfers large histories in smaller pieces so you can pick up where you left off.",
			},
			{
				title: "Load screenshots as you go",
				detail:
					"In linked Codex sessions, large images load as you scroll to them. Expand a tool to see its screenshots and full output.",
			},
			{
				title: "Reconnect with your draft intact",
				detail:
					"If a linked Codex session fails to load, choose Reconnect to try again. Your draft stays in the composer until you send it.",
			},
		],
	},
	{
		version: "1.18.85",
		title: "Follow a conversation as it happens",
		changes: [
			{
				title: "Steer Codex without losing your place",
				detail:
					"Follow-ups and replies stay where you sent them, even after a task folds up. Answer one question at a time and expand a long question later to see it in full.",
			},
			{
				title: "Resize a linked preview from your laptop",
				detail:
					"Update both computers, then drag the sidebar edge to change the page layout. Text stays sharper on high-resolution displays, and you can see when a message is still sending.",
			},
			{
				title: "Check your model and credits",
				detail:
					"New Claude sessions start with Opus 5.6. The picker shows model names. Click the coins beside Settings to check your available Codex balance when your account reports it.",
			},
			{
				title: "More room in compact panes",
				detail:
					"Secondary actions move into the menu as panes get narrower. Dark uses warmer surfaces and apricot links. Switching workspaces on Windows now uses the native file watcher to avoid a console flash.",
			},
		],
	},
] as const;

function versionParts(version: string): number[] | null {
	return /^\d+\.\d+\.\d+$/.test(version)
		? version.split(".").map(Number)
		: null;
}

function compareVersions(left: string, right: string): number {
	const a = versionParts(left) ?? [0, 0, 0];
	const b = versionParts(right) ?? [0, 0, 0];
	for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] - b[i];
	return 0;
}

export function releaseHighlightsFor(
	version: string,
	seenVersion?: string | null,
) {
	if (!versionParts(version)) return [];
	const shipped = RELEASE_HIGHLIGHTS.filter(
		(entry) => compareVersions(entry.version, version) <= 0,
	);
	if (!seenVersion || !versionParts(seenVersion)) return shipped.slice(-1);
	return shipped.filter(
		(entry) => compareVersions(entry.version, seenVersion) > 0,
	);
}
