import { cn } from "@superset/ui/utils";
import {
	type CSSProperties,
	useEffect,
	useState,
	useSyncExternalStore,
} from "react";
import { agentAccent } from "renderer/lib/agent-accent";
import {
	formatElapsed,
	typingFrame,
	WORKING_PHRASES,
} from "./working-indicator";
import "./working-indicator.css";

// Each set of four curved rays grows while the other recedes.
const starPoints =
	"M12 1C13.3 8.5 15.5 10.7 23 12C15.5 13.3 13.3 15.5 12 23C10.7 15.5 8.5 13.3 1 12C8.5 10.7 10.7 8.5 12 1Z";

const motionPreference =
	typeof window === "undefined"
		? undefined
		: window.matchMedia?.("(prefers-reduced-motion: reduce)");
const prefersReducedMotion = () => motionPreference?.matches ?? true;

function subscribeMotion(onChange: () => void) {
	motionPreference?.addEventListener("change", onChange);
	return () => motionPreference?.removeEventListener("change", onChange);
}

export function WorkingIndicator({
	startedAt,
	phrase = true,
	className,
}: {
	startedAt?: number;
	phrase?: boolean;
	className?: string;
}) {
	// Undated history can animate but has no measured elapsed time.
	const [animationOrigin] = useState(Date.now);
	const [now, setNow] = useState(Date.now);
	const start = startedAt ?? animationOrigin;
	const offset = start % WORKING_PHRASES.length;
	const reduced = useSyncExternalStore(
		subscribeMotion,
		prefersReducedMotion,
		() => true,
	);

	useEffect(() => {
		let timer: number;
		function tick() {
			window.clearTimeout(timer);
			if (document.hidden) return;
			const stamp = Date.now();
			const elapsed = Math.max(0, stamp - start);
			setNow(stamp);
			let nextIn = 1000 - (elapsed % 1000);
			if (phrase && !reduced)
				nextIn = Math.min(nextIn, typingFrame(elapsed, offset).nextIn);
			timer = window.setTimeout(tick, nextIn);
		}
		tick();
		document.addEventListener("visibilitychange", tick);
		return () => {
			window.clearTimeout(timer);
			document.removeEventListener("visibilitychange", tick);
		};
	}, [start, offset, phrase, reduced]);

	const elapsed = Math.max(0, now - start);
	const frame = phrase && !reduced ? typingFrame(elapsed, offset) : null;
	return (
		<output
			className={cn("claude-working", className)}
			style={
				{ "--claude-working-accent": agentAccent("claude") } as CSSProperties
			}
			aria-label="Claude is working"
			aria-live="off"
		>
			<svg
				className="claude-working-mark"
				viewBox="0 0 24 24"
				fill="currentColor"
				aria-hidden="true"
				focusable="false"
			>
				<path className="claude-star-rays" d={starPoints} />
				<path
					className="claude-star-rays claude-star-diagonals"
					d={starPoints}
				/>
			</svg>
			{phrase && (
				<span className="claude-working-word" aria-hidden>
					{frame?.text ?? "Working"}
					{frame && (
						<span
							className="claude-working-caret"
							data-holding={frame.holding}
						/>
					)}
				</span>
			)}
			{startedAt !== undefined && (
				<span className="claude-working-time" aria-hidden>
					{formatElapsed(elapsed)}
				</span>
			)}
		</output>
	);
}
