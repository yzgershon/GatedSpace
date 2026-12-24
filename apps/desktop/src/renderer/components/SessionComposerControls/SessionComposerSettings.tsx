import { Popover, PopoverContent, PopoverTrigger } from "@superset/ui/popover";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@superset/ui/select";
import {
	Brain,
	Check,
	ChevronDown,
	Hexagon,
	ListChecks,
	ShieldCheck,
	SlidersHorizontal,
	Terminal,
	Zap,
} from "lucide-react";
import { useId } from "react";
import { usePresetIcon } from "renderer/assets/app-icons/preset-icons";
import {
	effortLabel,
	SessionEffortSlider,
} from "renderer/components/SessionEffortControl";
import { sessionModelOptions } from "./model-labels";
import "./session-composer.css";

export interface ComposerMode {
	id: string;
	label: string;
	description: string;
	kind?: "plan" | "full";
}

export function SessionComposerSettings({
	provider,
	model,
	models,
	onModelChange,
	onModelMenuOpenChange,
	mode = "",
	modes = [],
	onModeChange,
	modeHint,
	effort,
	efforts,
	effortNames,
	deferEffortChange,
	showEffortReset,
	effortUnavailableReason,
	onEffortChange,
	fast = false,
	fastError,
	onFastChange,
	disabled = false,
	section = "all",
}: {
	provider: string;
	model: string;
	models: { id: string; name: string }[];
	onModelChange?: (value: string) => void;
	onModelMenuOpenChange?: (open: boolean) => void;
	mode?: string;
	modes?: ComposerMode[];
	onModeChange?: (value: string) => void;
	modeHint?: string;
	effort: string;
	efforts: readonly string[];
	effortNames?: Record<string, string>;
	deferEffortChange?: boolean;
	showEffortReset?: boolean;
	effortUnavailableReason?: string;
	onEffortChange: (value: string) => void;
	fast?: boolean;
	fastError?: string;
	onFastChange?: (value: boolean) => void;
	disabled?: boolean;
	/** The split icon layout reuses the same model, mode and effort controls. */
	section?: "all" | "model" | "permissions";
}) {
	const id = useId();
	const icon = usePresetIcon(provider.toLowerCase());
	const choices = sessionModelOptions(
		model && !models.some((entry) => entry.id === model)
			? [{ id: model, name: model }, ...models]
			: models,
	);
	const selected = choices.find((entry) => entry.id === model);
	const name = selected?.label || provider;
	const effortName = effortNames?.[effort] ?? effortLabel(effort);
	const modeName = modes.find((m) => m.id === mode)?.label ?? mode;
	const iconLayout = section !== "all";
	return (
		<Popover
			onOpenChange={
				section === "permissions" ? undefined : onModelMenuOpenChange
			}
		>
			<PopoverTrigger asChild>
				<button
					type="button"
					className={
						iconLayout ? "session-settings-icon" : "session-model-trigger"
					}
					aria-label={
						section === "model"
							? "Model and effort"
							: section === "permissions"
								? "Permissions"
								: `${name} settings`
					}
					title={
						section === "model"
							? [
									name,
									effortName,
									onFastChange && (fast ? "Fast on" : "Standard speed"),
								]
									.filter(Boolean)
									.join(" · ")
							: modeName
					}
				>
					{section === "model" ? (
						<Brain size={18} aria-hidden="true" />
					) : section === "permissions" ? (
						<span className="session-permissions-symbol" aria-hidden="true">
							<Hexagon size={20} />
							<Terminal size={11} />
						</span>
					) : (
						<>
							{fast && <Zap size={12} className="session-fast-indicator" />}
							<span>{name}</span>
							<ChevronDown size={13} />
						</>
					)}
				</button>
			</PopoverTrigger>
			<PopoverContent
				align="end"
				side="top"
				sideOffset={10}
				className="session-settings"
				aria-label={
					section === "model"
						? `${provider} model and effort`
						: section === "permissions"
							? `${provider} permissions`
							: `${provider} model and mode`
				}
			>
				{section !== "permissions" && (choices.length > 0 || onModelChange) && (
					<div className="session-model-row">
						<label htmlFor={`${id}-model`}>Model</label>
						<Select
							value={selected ? `model:${selected.id}` : ""}
							disabled={disabled || !onModelChange || !choices.length}
							onValueChange={(key) =>
								onModelChange?.(key.slice("model:".length))
							}
						>
							<SelectTrigger
								id={`${id}-model`}
								className="session-model-picker"
								size="sm"
								aria-label={`${provider} model`}
							>
								{icon && <img alt="" src={icon} />}
								<SelectValue placeholder="Choose model" />
							</SelectTrigger>
							<SelectContent
								className="session-model-menu"
								side="top"
								align="end"
								collisionPadding={8}
							>
								{choices.map((choice) => (
									<SelectItem
										key={choice.id}
										value={`model:${choice.id}`}
										textValue={choice.label}
										title={choice.id}
									>
										{choice.label}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
					</div>
				)}
				{section !== "model" && modes.length > 0 && (
					<div
						className="session-mode-list"
						role="radiogroup"
						aria-label="Session mode"
					>
						{modeHint && (
							<output className="session-mode-host">{modeHint}</output>
						)}
						{modes.map((m) => {
							const Icon =
								m.kind === "plan"
									? ListChecks
									: m.kind === "full"
										? ShieldCheck
										: SlidersHorizontal;
							return (
								<label key={m.id} data-selected={mode === m.id}>
									<input
										type="radio"
										name={`${id}-mode`}
										value={m.id}
										checked={mode === m.id}
										disabled={disabled || !onModeChange}
										onChange={() => onModeChange?.(m.id)}
									/>
									<Icon size={16} />
									<span>
										<strong>{m.label}</strong>
										<small>{m.description}</small>
									</span>
									<Check
										size={14}
										className="session-mode-check"
										aria-hidden="true"
									/>
								</label>
							);
						})}
					</div>
				)}
				{section !== "permissions" &&
					(efforts.length > 0 || effortUnavailableReason || fastError) && (
						<div className="session-settings-effort">
							{effortUnavailableReason ? (
								<output className="block text-sm text-muted-foreground select-text cursor-text">
									{effortUnavailableReason}
								</output>
							) : (
								<SessionEffortSlider
									value={effort}
									options={efforts}
									labels={effortNames}
									showReset={showEffortReset}
									deferChange={deferEffortChange}
									onChange={onEffortChange}
									model={name}
									compact
									fast={fast}
									fastUsage={
										provider === "Claude"
											? "Fast uses paid credits on Max"
											: undefined
									}
									onFastChange={onFastChange}
									disabled={disabled}
								/>
							)}
							{fastError && (
								<p
									role="alert"
									className="mt-2 select-text cursor-text text-xs text-destructive"
								>
									{fastError}
								</p>
							)}
						</div>
					)}
			</PopoverContent>
		</Popover>
	);
}
