import { ArrowUpRight, Laptop, Monitor } from "lucide-react";
import type { ReactElement } from "react";
import type { MovedSession } from "shared/linked-continuation";
import {
	type LinkedStatus,
	linkedPane,
	linkedPaneId,
	paneKeySchema,
} from "shared/linked-devices";
import { create } from "zustand";
import { useDeviceLinks } from "./device-state";

export type MoveIntent = {
	key: string;
	title: string;
	target: "laptop" | "desktop";
};
export const useMoveIntent = create<MoveIntent | null>(() => null);
export const useOpenMoved = create<MovedSession | null>(() => null);
export function openMoved(receipt: MovedSession) {
	useOpenMoved.setState(receipt, true);
}
export function movedPaneId(result: MovedSession, link: LinkedStatus) {
	return result.target === "desktop" && link.desktop
		? linkedPaneId(link.desktop.machineId, result.workspaceId, result.to)
		: result.to;
}
export function latestMove(paneId: string, link: LinkedStatus) {
	let key = linkedPane(paneId)?.key ?? paneId;
	const list = link.continuation?.moved;
	if (!list?.length) return;
	const history = new Map(list.map((item) => [item.from, item]));
	const seen = new Set<string>();
	let last: MovedSession | undefined;
	while (!seen.has(key)) {
		seen.add(key);
		const item = history.get(key);
		if (!item) break;
		last = item;
		key = item.to;
	}
	return last;
}
export function machineName(state: LinkedStatus) {
	return state.desktop?.name || state.self?.name || "Desktop";
}
export function optionsForPane(
	paneId: string,
	title: string,
	link = useDeviceLinks.getState(),
): Array<{
	key: string;
	label: string;
	icon: ReactElement;
	disabled: boolean;
	onSelect: () => void;
}> {
	const remote = linkedPane(paneId);
	if (
		(!link.client && !link.desktop) ||
		(!remote && !paneKeySchema.safeParse(paneId).success) ||
		(remote && remote.machineId !== link.desktop?.machineId)
	)
		return [];
	const onDesktop = !!remote || !!link.client;
	const machine = machineName(link);
	const moved = latestMove(paneId, link);
	if (moved)
		return [
			{
				key: "open-current",
				label: `Open latest on ${moved.target === "desktop" ? machine : "Laptop"}`,
				icon: <ArrowUpRight />,
				disabled: moved.target === "laptop" && !!link.client,
				onSelect: () => openMoved(moved),
			},
		];
	const choose = (target: MoveIntent["target"]) =>
		useMoveIntent.setState({ key: paneId, title, target }, true);
	return [
		{
			key: "continue-laptop",
			icon: <Laptop />,
			label: "Continue on Laptop",
			disabled: !onDesktop,
			onSelect: () => choose("laptop"),
		},
		{
			key: "continue-desktop",
			icon: <Monitor />,
			label: `Continue on ${machine}`,
			disabled: onDesktop,
			onSelect: () => choose("desktop"),
		},
	];
}
