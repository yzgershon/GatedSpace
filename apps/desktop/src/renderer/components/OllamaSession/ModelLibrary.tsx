import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from "@superset/ui/dialog";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@superset/ui/select";
import {
	Check,
	ChevronDown,
	Download,
	ExternalLink,
	Image as ImageIcon,
	Layers,
	RefreshCw,
} from "lucide-react";
import { useId, useState } from "react";
import { electronTrpc } from "renderer/lib/electron-trpc";
import {
	canonicalOllamaTag,
	type OllamaDownload,
	type OllamaModel,
	ollamaDownloadLabel,
	ollamaFamilies,
	ollamaTag,
} from "shared/ollama";

export function ModelLibrary({
	linked = false,
	models,
	selected,
	disabled,
	online,
	refreshing,
	downloads,
	onRefresh,
	onSelect,
	onDownload,
	onCancel,
}: {
	linked?: boolean;
	models: OllamaModel[];
	selected: string;
	disabled: boolean;
	online: boolean;
	refreshing: boolean;
	downloads: OllamaDownload[];
	onRefresh: () => void;
	onSelect: (name: string) => void;
	onDownload: (name: string) => Promise<void>;
	onCancel: (name: string) => Promise<void>;
}) {
	const [open, setOpen] = useState(false);
	const [browse, setBrowse] = useState(false);
	const [familyId, setFamilyId] = useState<string>(ollamaFamilies[0].id);
	const [size, setSize] = useState<string>(ollamaFamilies[0].sizes[0]);
	const [custom, setCustom] = useState("");
	const [error, setError] = useState("");
	const id = useId();
	const family = ollamaFamilies.find((f) => f.id === familyId);
	const name = family ? `${family.id}:${size}` : custom.trim();
	const tag = ollamaTag.safeParse(name);
	const bytes = electronTrpc.ollama.downloadSize.useQuery(
		{ model: name },
		{
			enabled: open && !linked && browse && Boolean(family),
			staleTime: 30 * 60_000,
			retry: false,
		},
	);
	const canonical = canonicalOllamaTag(name);
	const installed = models.find(
		(m) => canonicalOllamaTag(m.name) === canonical,
	);
	const vision =
		installed?.vision ??
		(typeof family?.vision === "boolean"
			? family.vision
			: family?.vision.includes(size));
	const active = downloads.filter((d) => d.status === "downloading");
	const current = downloads.find((d) => d.model === canonical);
	const choose = (value: string) => {
		onSelect(value);
		setOpen(false);
	};
	return (
		<Dialog
			open={open}
			onOpenChange={(value) => {
				setOpen(value);
				if (value) {
					setBrowse(!linked && online && !models.length);
					setError("");
					onRefresh();
				}
			}}
		>
			<DialogTrigger asChild>
				<button
					type="button"
					className="ollama-picker-trigger"
					aria-label="Choose Ollama model"
					title="Choose Ollama model"
				>
					<Layers size={15} />
					<span>{selected || "Choose model"}</span>
					<ChevronDown size={13} />
				</button>
			</DialogTrigger>
			<DialogContent className="ollama-model-dialog ollama-dark-surface">
				<DialogHeader>
					<DialogTitle>Ollama models</DialogTitle>
					<DialogDescription>
						{linked
							? "Choose an installed model on the linked computer."
							: "Choose a model to run on this computer."}
					</DialogDescription>
				</DialogHeader>
				<div className="ollama-library-nav">
					{linked ? (
						<span>Installed on desktop</span>
					) : (
						<div className="ollama-segments">
							<button
								type="button"
								aria-pressed={!browse}
								onClick={() => setBrowse(false)}
							>
								Installed
							</button>
							<button
								type="button"
								aria-pressed={browse}
								onClick={() => setBrowse(true)}
							>
								Download
							</button>
						</div>
					)}
					<button
						type="button"
						className="ollama-icon"
						aria-label="Refresh installed models"
						disabled={refreshing}
						onClick={onRefresh}
					>
						<RefreshCw
							size={15}
							className={refreshing ? "motion-safe:animate-spin" : ""}
						/>
					</button>
				</div>
				{linked || !browse ? (
					<div className="ollama-model-list">
						{models.map((model) => (
							<button
								type="button"
								key={model.name}
								disabled={disabled}
								aria-pressed={model.name === selected}
								onClick={() => choose(model.name)}
							>
								<span className="min-w-0">
									<strong>{model.name}</strong>
									<small>
										{[
											model.parameters,
											model.quantization,
											model.bytes > 0
												? `${(model.bytes / 1e9).toFixed(1)} GB`
												: "",
											model.vision ? "Text and images" : "Text",
										]
											.filter(Boolean)
											.join(" · ")}
									</small>
								</span>
								{model.vision && <ImageIcon size={15} aria-hidden="true" />}
								{model.name === selected && (
									<Check size={16} aria-label="Selected" />
								)}
							</button>
						))}
						{!models.length && (
							<p>
								{refreshing
									? "Checking installed models…"
									: linked
										? "Open Ollama and install a model on the desktop, then refresh."
										: online
											? "Download a model to start chatting."
											: "Open Ollama on this computer, then refresh."}
							</p>
						)}
					</div>
				) : (
					<div className="ollama-library-form">
						<label htmlFor={`${id}-family`}>Model family</label>
						<Select
							value={familyId}
							onValueChange={(value) => {
								setFamilyId(value);
								const next = ollamaFamilies.find((f) => f.id === value);
								if (next) setSize(next.sizes[0]);
								setError("");
							}}
						>
							<SelectTrigger id={`${id}-family`} className="w-full">
								<SelectValue />
							</SelectTrigger>
							<SelectContent position="popper" className="ollama-dark-surface">
								{ollamaFamilies.map((f) => (
									<SelectItem value={f.id} key={f.id}>
										{f.name}
									</SelectItem>
								))}
								<SelectItem value="custom">Other model or exact tag</SelectItem>
							</SelectContent>
						</Select>
						{family ? (
							<fieldset>
								<legend>Parameter size</legend>
								<div className="ollama-sizes">
									{family.sizes.map((n) => (
										<button
											type="button"
											aria-pressed={n === size}
											key={n}
											onClick={() => setSize(n)}
										>
											{n.toUpperCase()}
										</button>
									))}
								</div>
							</fieldset>
						) : (
							<>
								<label htmlFor={`${id}-tag`}>Library tag</label>
								<input
									id={`${id}-tag`}
									value={custom}
									onChange={(e) => {
										setCustom(e.target.value);
										setError("");
									}}
									placeholder="qwen3:8b"
									spellCheck={false}
									autoCapitalize="none"
								/>
							</>
						)}
						<a
							className="ollama-link"
							href={
								family
									? `https://ollama.com/library/${family.id}/tags`
									: "https://ollama.com/library"
							}
							target="_blank"
							rel="noreferrer"
						>
							View in the Ollama library <ExternalLink size={13} />
						</a>
						{installed && (
							<button
								type="button"
								className="ollama-model-use"
								disabled={disabled}
								onClick={() => choose(installed.name)}
							>
								<Check size={15} />
								Use {installed.name}
							</button>
						)}
						<button
							type="button"
							className="ollama-primary"
							disabled={
								!online || !tag.success || current?.status === "downloading"
							}
							onClick={() => {
								setError("");
								void onDownload(name).catch((e) => setError(e.message));
							}}
						>
							<Download size={15} />
							{current?.status === "downloading"
								? "Downloading"
								: installed
									? "Update"
									: "Download"}{" "}
							{name}
						</button>
						{family && (
							<p>
								{vision ? "Text and images" : "Text only"}
								{bytes.data
									? ` · ${ollamaDownloadLabel(bytes.data)} total`
									: ""}
							</p>
						)}
						{!online && <p>Open Ollama on this computer to download models.</p>}
						{!family && custom && !tag.success && (
							<p role="alert">{tag.error.issues[0]?.message}</p>
						)}
						{current && current.status !== "downloading" && (
							<output>
								{current.detail}
								{current.status === "complete"
									? " · Find it under Installed."
									: ""}
							</output>
						)}
					</div>
				)}
				{active.map((d) => (
					<div className="ollama-download" key={d.model}>
						<div>
							<strong>{d.model}</strong>
							<small>
								{d.total
									? `Layer ${Math.round((100 * (d.completed ?? 0)) / d.total)}% · `
									: ""}
								{d.detail}
							</small>
						</div>
						<button
							type="button"
							onClick={() =>
								void onCancel(d.model).catch((e) => setError(e.message))
							}
						>
							Cancel
						</button>
					</div>
				))}
				{error && (
					<p className="select-text cursor-text text-destructive" role="alert">
						{error}
					</p>
				)}
			</DialogContent>
		</Dialog>
	);
}
