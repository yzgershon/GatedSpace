import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { ChevronRight, type LucideIcon } from "lucide-react";
import { type ReactNode, useId, useState } from "react";

export function ActivityDisclosure({
	label,
	icon: Icon,
	running,
	failed,
	meta,
	children,
}: {
	label: string;
	icon: LucideIcon;
	running: boolean;
	failed?: string;
	meta?: ReactNode;
	children: ReactNode;
}) {
	const [open, setOpen] = useState(false);
	const reduced = useReducedMotion();
	const id = useId();
	return (
		<div
			className={`codex-action ${running ? "is-active" : ""} ${failed ? "is-failed" : ""}`}
		>
			<button
				type="button"
				className="codex-action-trigger"
				aria-expanded={open}
				aria-controls={id}
				onClick={() => setOpen(!open)}
				title={label}
			>
				<span className="codex-action-mark">
					<Icon size={16} />
					{running && <span className="codex-action-motion" />}
				</span>
				<span className="codex-action-label">{label}</span>
				{failed && <span className="codex-tool-error">{failed}</span>}
				{meta}
				<ChevronRight
					size={13}
					className={`codex-disclosure ${open ? "is-open" : ""}`}
				/>
			</button>
			<AnimatePresence initial={false}>
				{open && (
					<motion.div
						id={id}
						className="codex-reveal"
						initial={{ height: 0, opacity: 0 }}
						animate={{ height: "auto", opacity: 1 }}
						exit={{ height: 0, opacity: 0 }}
						transition={{
							duration: reduced ? 0 : 0.25,
							ease: [0.22, 1, 0.36, 1],
						}}
					>
						{children}
					</motion.div>
				)}
			</AnimatePresence>
		</div>
	);
}
