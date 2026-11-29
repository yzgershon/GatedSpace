/**
 * "Still working" — an animated mark, a gerund that types itself in, and how
 * long it's been.
 *
 * NO token count. A `↓12.4k` climbing beside the elapsed timer was a second
 * number moving at a different rate to the first, on a line whose whole job is
 * to answer "is it still going". The context fraction in the meta strip already
 * says how much has been spent, and says it about the session rather than about
 * the last few seconds.
 *
 * A static dim label can't distinguish "thinking hard" from "hung", which is the
 * only question anyone has while waiting. Motion answers it continuously, and
 * the elapsed counter answers it precisely.
 *
 * One timer drives everything. Frames, the phrase, the typing and the counter
 * are all pure functions of elapsed time (see working-indicator.ts), so there's
 * no animation state to drift out of sync, and remounting mid-turn resumes at
 * the right frame instead of restarting the word.
 */
import { cn } from "@superset/ui/utils";
import { useReducedMotion } from "framer-motion";
import { useEffect, useRef, useState } from "react";
import {
	CHAR_RISE_PX,
	caretVisible,
	formatElapsed,
	phraseAt,
	revealedChars,
	spinnerFrame,
	WORKING_PHRASES,
} from "./working-indicator";

export function WorkingIndicator({
	/** When the current stretch of work began. Defaults to first mount. */
	startedAt,
	/** Show the gerund. Off where the label is already saying what's happening. */
	phrase = true,
	className,
}: {
	startedAt?: number;
	phrase?: boolean;
	className?: string;
}) {
	// Derived from the prop, NOT captured in a ref.
	//
	// It used to be `useRef(startedAt ?? Date.now())`, which reads the prop once
	// and ignores it forever after. Whenever this stayed mounted across the start
	// of a new turn, the counter kept running from the previous turn's start —
	// which is why it looked like it had no idea when to reset. The prop is the
	// source of truth when it is given; the ref is only the fallback for callers
	// that don't pass one.
	const fallbackStart = useRef(Date.now());
	const start = startedAt ?? fallbackStart.current;

	// A per-instance offset so two panes working at once don't chant in unison.
	const offsetRef = useRef(Math.floor(Math.random() * WORKING_PHRASES.length));
	const [now, setNow] = useState(() => Date.now());
	const reduced = useReducedMotion();

	// requestAnimationFrame, not setInterval(FRAME_MS).
	//
	// The old 120ms tick was COARSER than the 45ms-per-character type-in, so the
	// phrase appeared in lurches of two or three letters at a time — which is
	// exactly why it didn't read as typing. Sampling every frame lets each
	// character land on its own, and the spinner's 120ms cadence still falls out
	// of the same elapsed-time maths. rAF also stops on its own when the window
	// is hidden, which an interval would not.
	useEffect(() => {
		if (reduced) {
			const timer = setInterval(() => setNow(Date.now()), 1000);
			return () => clearInterval(timer);
		}
		let frame = 0;
		const tick = () => {
			setNow(Date.now());
			frame = requestAnimationFrame(tick);
		};
		frame = requestAnimationFrame(tick);
		return () => cancelAnimationFrame(frame);
	}, [reduced]);

	// Clamped: a startedAt slightly in the future (clock skew between the stamp
	// and this render) would otherwise show a negative counter.
	const elapsed = Math.max(0, now - start);
	const offset = offsetRef.current;
	const full = reduced ? "Working" : phraseAt(elapsed, offset);
	const chars = reduced ? [] : revealedChars(elapsed, offset);

	return (
		// <output> is the semantic element for a live result, and carries
		// role="status" implicitly — which is also what makes the label valid,
		// since a bare span can't take one.
		<output
			aria-live="off"
			className={cn("flex items-baseline gap-2 text-[13.5px]", className)}
			// The full phrase, so a screen reader gets a word rather than a word
			// being typed one letter at a time.
			aria-label={`${full}, ${formatElapsed(elapsed)}`}
		>
			{/*
			 * The mark takes the theme's primary colour rather than a hardcoded
			 * orange. It used to be literally "#d97757" on the reasoning that
			 * Claude's orange is Claude's orange — which meant it stayed orange in
			 * Dracula and Koi, where nothing else is.
			 */}
			<span
				aria-hidden
				className="inline-block w-3 text-center font-mono text-primary"
			>
				{reduced ? "✳" : spinnerFrame(elapsed)}
			</span>
			{phrase && reduced ? (
				<span>{full}</span>
			) : phrase ? (
				/*
				 * Every character is rendered from the first frame and only its
				 * opacity changes, so the line's width never moves. Revealing a
				 * growing prefix instead shoves the elapsed counter a few pixels
				 * per character, and that jitter is more noticeable than the typing.
				 */
				<span aria-hidden className="whitespace-pre text-foreground">
					{chars.map((entry, index) => (
						<span
							// Index is a stable key here: the span count is the phrase
							// length, and a phrase change replaces the whole run anyway.
							// biome-ignore lint/suspicious/noArrayIndexKey: positional by nature
							key={index}
							className="inline-block"
							style={{
								opacity: entry.progress,
								transform: `translateY(${(1 - entry.progress) * CHAR_RISE_PX}px)`,
							}}
						>
							{entry.char}
						</span>
					))}
					{/* A caret is what makes this read as typing rather than as text
					    fading up. Solid while characters arrive, blinking after. */}
					<span
						className="ml-px inline-block w-[1px] self-stretch bg-foreground/70 align-middle"
						style={{
							height: "0.9em",
							opacity: caretVisible(elapsed, offset) ? 1 : 0,
						}}
					/>
				</span>
			) : null}
			<span className="text-muted-foreground/70 tabular-nums">
				{formatElapsed(elapsed)}
			</span>
		</output>
	);
}
