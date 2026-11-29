import { create } from "zustand";
import { persist } from "zustand/middleware";

type ClaudeLayout = "conversation" | "editor";

export const useClaudeLayout = create<{
	layout: ClaudeLayout;
	setLayout: (layout: ClaudeLayout) => void;
}>()(
	persist(
		(set) => ({
			layout: "conversation",
			setLayout: (layout) => set({ layout }),
		}),
		{ name: "gatedspace-claude-layout", version: 1 },
	),
);
