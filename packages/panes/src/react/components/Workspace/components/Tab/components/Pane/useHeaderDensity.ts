import { type RefObject, useLayoutEffect, useState } from "react";

type Density = "full" | "short" | "compact";

function densityFor(width: number): Density {
	if (width < 380) return "compact";
	if (width < 500) return "short";
	return "full";
}

/** Observe the pane, not the window or the variable-width title. Only update
 * the header at a breakpoint. Resizing must not remount the running pane. */
export function useHeaderDensity(
	ref: RefObject<HTMLDivElement | null>,
	enabled: boolean,
): Density {
	const [density, setDensity] = useState<Density>("full");
	useLayoutEffect(() => {
		const pane = ref.current;
		if (!pane || !enabled) return;
		let last = densityFor(pane.clientWidth);
		setDensity(last);
		const observer = new ResizeObserver(([entry]) => {
			if (!entry || !entry.contentRect.width) return;
			const next = densityFor(entry.contentRect.width);
			if (last === next) return;
			last = next;
			setDensity(next);
		});
		observer.observe(pane);
		return () => observer.disconnect();
	}, [ref, enabled]);
	return enabled ? density : "full";
}
