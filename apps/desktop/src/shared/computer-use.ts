export interface ComputerUseState {
	phase: "off" | "connecting" | "ready" | "paused" | "stopping" | "error";
	owner?: string;
	activity?: string;
	setupMessage?: string;
	error?: string;
	request?: { owner: string; reason: string };
}

export const COMPUTER_IDLE_TIMEOUT_MS = 60_000;

export const COMPUTER_STOP_SHORTCUT = "Control+Alt+Shift+Escape";
export const COMPUTER_STOP_LABEL = "Ctrl + Alt + Shift + Esc";
export const COMPUTER_ENABLED_MESSAGE =
	"I clicked Enable computer control for this pane. Continue the desktop task I requested. This does not approve unrelated or consequential actions.";

export interface ComputerPointer {
	x: number;
	y: number;
	displayX: number;
	displayY: number;
}
