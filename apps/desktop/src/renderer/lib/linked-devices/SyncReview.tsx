import { Button } from "@superset/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from "@superset/ui/dialog";
import {
	ArrowLeft,
	ArrowRightLeft,
	ChevronRight,
	Folder,
	Search,
} from "lucide-react";
import { useEffect, useState } from "react";
import { electronTrpcClient } from "renderer/lib/trpc-client";
import type {
	ComparePath,
	CompareReport,
	CompareScope,
	FolderCommand,
	InspectRequest,
} from "shared/linked-continuation";

const n = (value: number) => value.toLocaleString();
function size(bytes: number) {
	if (bytes < 1024) return `${n(bytes)} B`;
	if (bytes < 1048576) return `${(bytes / 1024).toFixed(1)} KiB`;
	if (bytes < 1073741824) return `${(bytes / 1048576).toFixed(1)} MiB`;
	return `${(bytes / 1073741824).toFixed(2)} GiB`;
}
function available(row: CompareScope) {
	return (
		!row.overlap &&
		!!(
			row.laptop +
			row.desktop +
			row.equal +
			row.lineEndings +
			row.conflict +
			row.missing
		)
	);
}
const needsReview = (row: CompareScope) => !!(row.conflict || row.missing);
function summary(row: CompareScope, pc: string) {
	if (row.overlap)
		return "An earlier copy is in From-Laptop. Reconcile both copies first.";
	if (!available(row)) return "Excluded on one or both computers";
	return (
		[
			row.laptop ? `${n(row.laptop)} to ${pc}` : "",
			row.desktop ? `${n(row.desktop)} to Laptop` : "",
			row.equal + row.lineEndings
				? `${n(row.equal + row.lineEndings)} matching`
				: "",
			row.excluded ? `${n(row.excluded)} excluded` : "",
		]
			.filter(Boolean)
			.join(" · ") || "Different versions on each computer"
	);
}
interface Props {
	report: CompareReport;
	enabled: boolean;
	working: boolean;
	title: string;
	run: (cmd: FolderCommand) => Promise<boolean>;
	error?: string;
	close: () => void;
}
const priority = (x: CompareScope) =>
	needsReview(x) ? 0 : !available(x) ? 3 : x.laptop + x.desktop ? 1 : 2;
type Tab = "All" | "Changes" | "Review" | "Excluded";
export function SyncReview(props: Props) {
	const { report, enabled, working, title, run, close, error } = props;
	const [checked, setChecked] = useState(
		() => new Set(report.scopes.filter((s) => s.selected).map((s) => s.key)),
	);
	const [scope, setScope] = useState<CompareScope>();
	const [tab, setTab] = useState<Tab>("All");
	const [search, setSearch] = useState("");
	const [confirm, setConfirm] = useState(false);
	const groups = report.scopes;
	const selected = groups.filter((s) => checked.has(s.key));
	const files = selected.reduce((s, x) => s + x.laptop + x.desktop, 0);
	const bytes = selected.reduce((s, x) => s + x.bytes, 0);
	const holds = selected.reduce((s, x) => s + x.conflict + x.missing, 0);
	const visible = groups
		.filter(
			(s) =>
				s.name.toLowerCase().includes(search.trim().toLowerCase()) &&
				(tab === "Review"
					? needsReview(s)
					: tab === "Changes"
						? !!(s.laptop + s.desktop)
						: tab === "Excluded"
							? !available(s)
							: true),
		)
		.sort((a, b) => priority(a) - priority(b) || a.name.localeCompare(b.name));
	function toggle(key: string) {
		const keys = new Set(checked);
		if (keys.has(key)) keys.delete(key);
		else keys.add(key);
		setChecked(keys);
	}
	async function start() {
		if (
			await run({
				action: "enable",
				review: report.id,
				selection: [...checked],
			})
		)
			close();
	}
	return (
		<Dialog
			open
			onOpenChange={(open) => {
				if (!open) close();
			}}
		>
			<DialogContent className="flex max-h-[88vh] min-w-0 flex-col gap-0 overflow-hidden p-0 sm:max-w-2xl">
				<DialogHeader className="gap-2 px-5 pt-5 pb-3 pr-12 text-left">
					<DialogTitle className="truncate">
						{scope?.name ??
							(confirm ? "Start automatic sync?" : "Compare folders")}
					</DialogTitle>
					<DialogDescription className="break-words text-xs leading-relaxed">
						{scope
							? "Inspect individual files and compare sizes on both computers."
							: confirm
								? "While both computers are connected, edits and new files in the selected items will copy in both directions. Changes made offline are checked on reconnect."
								: enabled
									? "Pause sync to change which top-level items are included. Open an item to review its files."
									: "Choose which folders and files should sync. New items at the top level wait for your approval."}
					</DialogDescription>
				</DialogHeader>
				{scope ? (
					<FileList {...props} scope={scope} back={() => setScope(undefined)} />
				) : (
					<>
						{!confirm && (
							<div className="grid gap-3 border-b px-5 pb-3">
								<div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
									<span>{n(report.equal + report.lineEndings)} matching</span>
									<span>
										{n(report.laptop)} to {title}
									</span>
									<span>{n(report.desktop)} to Laptop</span>
									<span
										className={
											report.conflict + report.missing ? "text-foreground" : ""
										}
									>
										{n(report.conflict + report.missing)} to review
									</span>
								</div>
								<div className="flex flex-wrap items-center gap-1">
									{(["All", "Changes", "Review", "Excluded"] as const).map(
										(t) => (
											<Button
												size="sm"
												key={t}
												variant={tab === t ? "secondary" : "ghost"}
												aria-pressed={tab === t}
												className="h-7 px-2 text-xs"
												onClick={() => setTab(t)}
											>
												{t}
											</Button>
										),
									)}
									<label className="ml-auto flex h-8 min-w-0 flex-1 basis-36 items-center gap-2 rounded-md border px-2 text-muted-foreground focus-within:ring-2 focus-within:ring-ring">
										<Search className="size-3.5" />
										<input
											className="min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none"
											type="search"
											aria-label="Find a top-level item"
											placeholder="Find an item"
											value={search}
											onChange={(e) => setSearch(e.target.value)}
										/>
									</label>
								</div>
								{!enabled && (
									<div className="flex flex-wrap items-center justify-between gap-2 text-xs">
										<button
											type="button"
											disabled={working}
											className="text-primary disabled:opacity-60"
											onClick={() =>
												setChecked(
													new Set([
														...checked,
														...visible
															.filter((s) => available(s) && !needsReview(s))
															.map((s) => s.key),
													]),
												)
											}
										>
											Select visible without conflicts
										</button>
										<button
											type="button"
											disabled={working}
											onClick={() => setChecked(new Set())}
											className="text-muted-foreground"
										>
											Clear selection
										</button>
									</div>
								)}
							</div>
						)}
						<div className="min-h-0 flex-1 overflow-y-auto px-5">
							{!(confirm ? selected : visible).length && (
								<p className="py-10 text-center text-sm text-muted-foreground">
									No matching items
								</p>
							)}
							{(confirm ? selected : visible).map((row) => (
								<div
									key={row.key}
									className="flex min-w-0 items-center gap-3 border-b py-2 last:border-0"
								>
									{!confirm ? (
										<input
											className="size-4 shrink-0 cursor-pointer rounded accent-primary disabled:cursor-default"
											aria-label={`Sync ${row.name}`}
											type="checkbox"
											disabled={enabled || working || !available(row)}
											checked={checked.has(row.key)}
											onChange={() => toggle(row.key)}
										/>
									) : (
										<Folder className="size-4 shrink-0 text-muted-foreground" />
									)}
									<button
										type="button"
										disabled={confirm || row.overlap}
										className="flex min-w-0 flex-1 items-center gap-2 rounded-md p-1 text-left enabled:hover:bg-muted/60"
										onClick={() => setScope(row)}
									>
										<span className="grid min-w-0 flex-1 gap-1">
											<span
												className="truncate text-sm font-medium"
												title={row.name}
											>
												{row.name}
											</span>
											<span className="text-xs text-muted-foreground">
												{summary(row, title)}
											</span>
										</span>
										{needsReview(row) ? (
											<span className="text-xs font-medium text-primary">
												{n(row.conflict + row.missing)} to review
											</span>
										) : row.bytes ? (
											<span className="text-xs text-muted-foreground">
												{size(row.bytes)}
											</span>
										) : null}
										{!confirm && !row.overlap && (
											<ChevronRight className="size-4 shrink-0 text-muted-foreground" />
										)}
									</button>
								</div>
							))}
						</div>
						<div className="grid gap-3 border-t bg-muted/20 px-5 py-4 text-xs">
							{confirm ? (
								<p className="leading-relaxed">
									Conflicts and deletions stay on hold. Replacements keep the
									previous version on the receiving computer. Check that the
									selection contains no private data before starting.
								</p>
							) : (
								<p className="text-muted-foreground">
									{n(report.excluded)} paths held · {n(report.skipped)} files or
									folders filtered · {n(report.lineEndings)} match except for
									line endings
								</p>
							)}
							{report.errors > 0 && (
								<p className="select-text text-destructive">
									{n(report.errors)} items couldn’t be checked or copied. Check
									both folders and compare again.
								</p>
							)}
							<div className="flex flex-wrap items-center gap-2">
								<div
									aria-live="polite"
									className="mr-auto min-w-0 text-muted-foreground"
								>
									<b className="font-medium text-foreground">
										{n(checked.size)} selected
									</b>{" "}
									· {n(files)} files ({size(bytes)})
									{holds ? ` · ${n(holds)} held` : ""}
								</div>
								<Button
									size="sm"
									variant="outline"
									onClick={() => (confirm ? setConfirm(false) : close())}
								>
									{confirm ? "Back" : enabled ? "Done" : "Cancel"}
								</Button>
								{!enabled && (
									<Button
										size="sm"
										disabled={!checked.size || working || report.errors > 0}
										onClick={confirm ? start : () => setConfirm(true)}
									>
										{confirm ? "Start sync" : "Review selection"}
									</Button>
								)}
							</div>
						</div>
					</>
				)}
				{error && (
					<p
						className="select-text px-5 pb-3 text-xs text-destructive"
						role="alert"
					>
						{error}
					</p>
				)}
			</DialogContent>
		</Dialog>
	);
}

function FileList({
	scope,
	back,
	title,
	enabled,
	working,
	report,
	run,
}: Props & { scope: CompareScope; back: () => void }) {
	const [filter, setFilter] = useState<InspectRequest["filter"]>(
		needsReview(scope)
			? "attention"
			: scope.laptop + scope.desktop
				? "changes"
				: "all",
	);
	const [query, setQuery] = useState("");
	const [offset, setOffset] = useState(0);
	const [data, setData] = useState<{ rows: ComparePath[]; total: number }>();
	const [message, setMessage] = useState("");
	const [resolution, setResolution] = useState<{
		row: ComparePath;
		source: "laptop" | "desktop";
	}>();
	useEffect(() => {
		let active = true;
		setData(undefined);
		setMessage("");
		const timer = setTimeout(
			() => {
				electronTrpcClient.linkedDevices.comparison
					.query({ id: report.id, scope: scope.key, query, filter, offset })
					.then((items) => {
						if (active) setData(items);
					})
					.catch((e) => {
						if (active) setMessage(e.message);
					});
			},
			query ? 180 : 0,
		);
		return () => {
			active = false;
			clearTimeout(timer);
		};
	}, [report.id, scope.key, query, filter, offset]);
	const labels: Record<ComparePath["action"], string> = {
		laptop: `To ${title}`,
		desktop: "To Laptop",
		conflict: "Conflict",
		missing: "Removed on one computer",
		equal: "Matching",
		lineEndings: "Only line endings differ",
		excluded: "Excluded",
		error: "Check this file",
	};
	const editable = enabled && scope.selected;
	if (resolution) {
		const { row, source } = resolution;
		const [from, to] =
			source === "laptop" ? ["Laptop", title] : [title, "Laptop"];
		return (
			<div className="grid gap-4 overflow-y-auto px-5 pb-5 text-sm">
				<p className="select-text break-all rounded-md border bg-muted/30 p-3 font-mono text-xs">
					{row.path}
				</p>
				<p>
					{row.action === "missing"
						? `Restore the missing file on ${to} from ${from}?`
						: "Replace the file on " +
							to +
							" with the version from " +
							from +
							"? The previous version will stay in Saved versions on " +
							to +
							"."}
				</p>
				<div className="flex flex-wrap justify-end gap-2">
					<Button
						size="sm"
						variant="outline"
						onClick={() => setResolution(undefined)}
					>
						Back
					</Button>
					<Button
						size="sm"
						disabled={working}
						onClick={async () => {
							if (
								await run({
									action: "resolve",
									review: report.id,
									path: row.path,
									source,
								})
							)
								setResolution(undefined);
						}}
					>
						Use {from} version
					</Button>
				</div>
			</div>
		);
	}
	return (
		<>
			<div className="flex flex-wrap items-center gap-2 border-b px-5 pb-3">
				<Button size="sm" variant="ghost" onClick={back}>
					<ArrowLeft className="size-4" />
					All items
				</Button>
				<select
					aria-label="Filter files"
					className="h-8 max-w-full rounded-md border bg-background px-1 text-xs"
					value={filter}
					onChange={(e) => {
						setFilter(e.target.value as InspectRequest["filter"]);
						setOffset(0);
					}}
				>
					<option value="attention">Needs review</option>
					<option value="changes">Changes</option>
					<option value="all">All files</option>
				</select>
				<input
					className="h-8 min-w-0 flex-1 rounded-md border bg-background px-2 text-xs"
					type="search"
					aria-label="Find files"
					placeholder="Find files"
					value={query}
					maxLength={256}
					onChange={(e) => {
						setQuery(e.target.value);
						setOffset(0);
					}}
				/>
			</div>
			<div className="min-h-0 flex-1 overflow-y-auto px-5">
				{message ? (
					<p className="py-3 text-destructive" role="alert">
						{message}
					</p>
				) : !data?.rows.length ? (
					<p className="py-8 text-center text-sm text-muted-foreground">
						{data ? "No files match" : "Loading files…"}
					</p>
				) : null}
				{data?.rows.map((row) => (
					<div
						key={row.path}
						className="grid gap-1 border-b py-3 text-xs last:border-b-0"
					>
						<p className="select-text break-all text-sm">{row.path}</p>
						<div className="flex flex-wrap gap-x-4 gap-y-1 text-muted-foreground">
							<span className="font-medium text-foreground">
								{labels[row.action]}
							</span>
							{row.laptop !== undefined && (
								<span>Laptop · {size(row.laptop)}</span>
							)}
							{row.desktop !== undefined && (
								<span>
									{title} · {size(row.desktop)}
								</span>
							)}
						</div>
						{row.problem && (
							<span className="text-destructive">{row.problem}</span>
						)}
						{row.action === "conflict" && (
							<CompareText
								title={title}
								path={row.path}
								review={report.id}
								working={working}
							/>
						)}
						{editable &&
							(row.action === "conflict" || row.action === "missing") && (
								<div className="mt-1 flex flex-wrap items-center gap-2">
									{(["laptop", "desktop"] as const).map((source) =>
										row[source] !== undefined ? (
											<Button
												key={source}
												size="sm"
												variant="outline"
												disabled={working}
												onClick={() => setResolution({ row, source })}
											>
												{row.action === "missing" ? "Restore from " : "Use "}
												{source === "laptop" ? "Laptop" : title}
											</Button>
										) : null,
									)}
								</div>
							)}
					</div>
				))}
			</div>
			<div className="flex flex-wrap items-center gap-2 border-t px-5 py-3 text-xs text-muted-foreground">
				{!editable && needsReview(scope) && (
					<p className="flex w-full items-center gap-2">
						<ArrowRightLeft className="size-4 shrink-0" />
						Different versions stay separate. After enabling this item you can
						choose a version for each file.
					</p>
				)}
				<span className="mr-auto">
					{data && data.total > 0
						? n(offset + 1) +
							"–" +
							n(offset + data.rows.length) +
							" of " +
							n(data.total)
						: ""}
				</span>
				<Button
					size="sm"
					variant="ghost"
					disabled={offset === 0}
					onClick={() => setOffset(offset - 60)}
				>
					Previous
				</Button>
				<Button
					size="sm"
					variant="ghost"
					disabled={!data || offset + 60 >= data.total}
					onClick={() => setOffset(offset + 60)}
				>
					Next
				</Button>
			</div>
		</>
	);
}

function CompareText({
	title,
	path,
	review,
	working,
}: {
	title: string;
	path: string;
	review: string;
	working: boolean;
}) {
	const [text, setText] = useState<{ laptop: string; desktop: string }>();
	const [pending, setPending] = useState(false);
	const [error, setError] = useState("");
	async function show() {
		if (text) {
			setText(undefined);
			return;
		}
		setPending(true);
		setError("");
		try {
			setText(
				await electronTrpcClient.linkedDevices.conflictText.query({
					review,
					path,
				}),
			);
		} catch (e) {
			setError(
				e instanceof Error
					? e.message
					: "Couldn’t read both files. Compare again.",
			);
		} finally {
			setPending(false);
		}
	}
	const a = text?.laptop.replaceAll("\r\n", "\n").split("\n") ?? [];
	const b = text?.desktop.replaceAll("\r\n", "\n").split("\n") ?? [];
	let i = 0;
	while (i < a.length && i < b.length && a[i] === b[i]) i++;
	const from = Math.max(0, i - 2);
	return (
		<div className="my-1 min-w-0 space-y-2">
			<button
				className="text-primary hover:underline disabled:opacity-60"
				type="button"
				aria-expanded={!!text}
				disabled={working || pending}
				onClick={show}
			>
				{pending ? "Loading…" : text ? "Hide comparison" : "Compare text"}
			</button>
			{error && <p className="text-muted-foreground">{error}</p>}
			{text && (
				<div className="grid min-w-0 gap-2">
					<p className="text-muted-foreground">
						{i === a.length && i === b.length
							? "Different filename or encoding"
							: `First difference on line ${n(i + 1)}`}
					</p>
					{([a, b] as const).map((lines, k) => (
						<section
							key={k === 0 ? "laptop" : "desktop"}
							className="min-w-0 overflow-hidden rounded-md border"
						>
							<h5 className="bg-muted/40 px-3 py-1 text-muted-foreground">
								{k === 0 ? "Laptop" : title} · {n(lines.length)}{" "}
								{lines.length === 1 ? "line" : "lines"}
							</h5>
							<pre
								className="max-h-36 select-text overflow-auto bg-card py-2 text-xs"
								dir="ltr"
							>
								{lines.slice(from, i + 8).map((line, j) => (
									<span
										key={(j + from).toString()}
										className={
											"block w-max min-w-full px-3 py-0.5 " +
											(j + from === i ? "bg-primary/10 text-primary" : "")
										}
									>
										<span className="mr-3 select-none text-muted-foreground">
											{j + from + 1}
										</span>
										{line}
									</span>
								))}
							</pre>
						</section>
					))}
				</div>
			)}
		</div>
	);
}
