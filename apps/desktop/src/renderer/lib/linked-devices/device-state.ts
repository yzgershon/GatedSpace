import { emptyLinkStatus, type LinkedStatus } from "shared/linked-devices";
import { create } from "zustand";
export const initial = { ...emptyLinkStatus, received: false };
export const useDeviceLinks = create<LinkedStatus & { received: boolean }>(
	() => initial,
);
