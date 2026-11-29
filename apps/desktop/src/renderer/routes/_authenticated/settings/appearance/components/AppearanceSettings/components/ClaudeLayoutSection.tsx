import { useClaudeLayout } from "renderer/stores/claude-layout";

export function ClaudeLayoutSection() {
	const { layout, setLayout } = useClaudeLayout();
	return (
		<fieldset className="min-w-0">
			<legend className="mb-2 text-sm font-medium">
				Claude session layout
			</legend>
			<div className="grid gap-2 sm:grid-cols-2">
				{(
					[
						[
							"conversation",
							"Conversation",
							"Codex-style chat with expandable tool activity.",
						],
						[
							"editor",
							"Editor",
							"The original Claude pane with inline tools and pinned prompts.",
						],
					] as const
				).map(([value, title, description]) => (
					<label
						key={value}
						className="flex cursor-pointer items-start gap-3 rounded-lg border border-border p-3 hover:bg-accent/30 has-[:checked]:border-ring/60 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring"
					>
						<input
							className="mt-1 accent-highlight"
							type="radio"
							name="claude-session-layout"
							value={value}
							checked={layout === value}
							onChange={() => setLayout(value)}
						/>
						<span className="min-w-0">
							<span className="block text-sm font-medium">{title}</span>
							<span className="text-xs text-muted-foreground">
								{description}
							</span>
						</span>
					</label>
				))}
			</div>
		</fieldset>
	);
}
