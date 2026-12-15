import { Button } from "@superset/ui/button";
import { Component, type ReactNode } from "react";

interface Props {
	children: ReactNode;
	onClose: () => Promise<void>;
}

export class PaneErrorBoundary extends Component<
	Props,
	{ error: Error | null }
> {
	state = { error: null as Error | null };

	static getDerivedStateFromError(error: unknown) {
		return { error: error instanceof Error ? error : new Error(String(error)) };
	}

	render() {
		const { error } = this.state;
		if (!error) return this.props.children;
		return (
			<div
				role="alert"
				className="flex h-full min-w-0 flex-col items-center justify-center gap-3 overflow-auto bg-background p-4 text-foreground"
			>
				<h2 className="text-sm font-medium">This pane couldn’t open</h2>
				<div className="flex flex-wrap justify-center gap-2">
					<Button size="sm" onClick={() => this.setState({ error: null })}>
						Retry pane
					</Button>
					<Button size="sm" variant="outline" onClick={this.props.onClose}>
						Close pane
					</Button>
				</div>
				<details className="max-w-full text-xs text-muted-foreground">
					<summary className="cursor-pointer">Error details</summary>
					<p className="mt-2 select-text break-words">{error.message}</p>
				</details>
			</div>
		);
	}
}
