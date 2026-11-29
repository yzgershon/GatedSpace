import { lazy, type ReactNode, Suspense, useEffect, useState } from "react";
import { EnsembleErrorBoundary } from "renderer/components/EnsembleWorkspace/EnsembleErrorBoundary";
import { useFlockNavigation } from "renderer/components/EnsembleWorkspace/flock-navigation";
import { HotkeyScope } from "renderer/hotkeys/HotkeyScope";

const EnsemblePanel = lazy(() =>
	import("renderer/components/EnsembleWorkspace/EnsemblePanel").then(
		(module) => ({
			default: module.EnsemblePanel,
		}),
	),
);

/** Keep panes and the Flock draft alive while switching between the two views. */
export function DashboardContent({ children }: { children: ReactNode }) {
	const flock = useFlockNavigation();
	const [visited, setVisited] = useState(false);
	useEffect(() => {
		if (flock.open) setVisited(true);
	}, [flock.open]);
	return (
		<div className="relative flex flex-1 min-h-0 min-w-0">
			<div
				className="flex flex-1 min-h-0 min-w-0"
				style={{ display: flock.open ? "none" : undefined }}
				aria-hidden={flock.open || undefined}
				inert={flock.open}
			>
				<HotkeyScope enabled={!flock.open}>{children}</HotkeyScope>
			</div>
			{(flock.open || visited) && (
				<section
					aria-label="Flock workspace"
					aria-hidden={!flock.open || undefined}
					inert={!flock.open}
					className="absolute inset-0 isolate flex min-h-0 min-w-0 overflow-hidden bg-[var(--gs-pane-well)] p-[calc(var(--gs-pane-inset,0px)*2)]"
					style={{ display: flock.open ? undefined : "none" }}
				>
					<EnsembleErrorBoundary>
						<Suspense
							fallback={<output className="p-6">Opening Flock…</output>}
						>
							<EnsemblePanel active={flock.open} />
						</Suspense>
					</EnsembleErrorBoundary>
				</section>
			)}
		</div>
	);
}
