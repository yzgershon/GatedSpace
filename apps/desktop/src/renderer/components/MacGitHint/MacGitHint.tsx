import { PLATFORM } from "renderer/hotkeys/registry";

export function MacGitHint() {
	if (PLATFORM !== "mac") return null;
	return (
		<p className="select-text cursor-text text-sm leading-relaxed text-muted-foreground">
			Need Git on this Mac? Run{" "}
			<code className="select-all rounded bg-muted px-1 py-0.5 text-foreground">
				xcode-select --install
			</code>{" "}
			in Terminal and finish Apple’s Command Line Tools setup before opening a
			folder.
		</p>
	);
}
