import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { ChevronRight, Pencil, SquareTerminal } from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import { activityGroupLabel } from "./activity-groups";

export function ActivityGroup({
	types,
	status,
	renderRows,
}: {
	types: ReadonlySet<string>;
	status?: "Failed" | "Interrupted";
	renderRows: () => ReactNode;
}) {
	const [open, setOpen] = useState(false);
	const reduced = useReducedMotion();
	const id = useId();
	const Icon = types.has("fileChange") ? Pencil : SquareTerminal;
	const label = activityGroupLabel(types);
	return (
		<div className="codex-action-group">
			<button
				type="button"
				className="codex-group-heading"
				aria-expanded={open}
				aria-controls={id}
				title={label}
				onClick={() => setOpen(!open)}
			>
				<Icon size={16} />
				<span>{label}</span>
				{status && (
					<span
						className={
							status === "Failed" ? "codex-tool-error shrink-0" : "shrink-0"
						}
					>
						{status}
					</span>
				)}
				<ChevronRight
					size={13}
					className={`codex-disclosure ${open ? "is-open" : ""}`}
				/>
			</button>
			<div id={id} inert={!open}>
				<AnimatePresence initial={false}>
					{open && (
						<motion.div
							className="codex-reveal codex-group-rows"
							initial={{ height: 0, opacity: 0 }}
							animate={{ height: "auto", opacity: 1 }}
							exit={{ height: 0, opacity: 0 }}
							transition={{ duration: reduced ? 0 : 0.25 }}
						>
							{renderRows()}
						</motion.div>
					)}
				</AnimatePresence>
			</div>
		</div>
	);
}
