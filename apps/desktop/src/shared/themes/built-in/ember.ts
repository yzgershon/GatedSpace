import type { Theme } from "../types";

// Keep the same ID for existing preferences, including users following system dark mode.
export const darkTheme: Theme = {
	id: "dark",
	name: "Dark",
	description: "Warm black with apricot accents",
	author: "Superset",
	type: "dark",
	isBuiltIn: true,

	ui: {
		background: "#11100f",
		foreground: "#f2efec",
		card: "#211f1e",
		cardForeground: "#f2efec",
		popover: "#262422",
		popoverForeground: "#f2efec",

		primary: "#ffad80",
		primaryForeground: "#21150f",
		secondary: "#302d2b",
		secondaryForeground: "#f2efec",
		muted: "#2b2928",
		mutedForeground: "#b9b3af",
		accent: "#383330",
		accentForeground: "#fff6ef",

		tertiary: "#191817",
		tertiaryActive: "#292624",
		destructive: "#ff8881",
		destructiveForeground: "#280d0d",
		border: "#3d3937",
		input: "#514b47",
		ring: "#ffad80",

		chart1: "#ffad80",
		chart2: "#80d5aa",
		chart3: "#efca7a",
		chart4: "#b6a3f1",
		chart5: "#ff8881",

		sidebar: "#191817",
		sidebarForeground: "#f2efec",
		sidebarPrimary: "#ffad80",
		sidebarPrimaryForeground: "#21150f",
		sidebarAccent: "#302c2a",
		sidebarAccentForeground: "#fff6ef",
		sidebarBorder: "#393533",

		sidebarRing: "#ffad80",
		highlightMatch: "rgba(255, 173, 128, 0.18)",
		highlightActive: "rgba(255, 173, 128, 0.38)",
		highlight: "#ffad80",

		highlightForeground: "#21150f",
		success: "#80d5aa",
		successForeground: "#0d1d16",
		warning: "#efca7a",
		warningForeground: "#221905",
		info: "#8cbdf8",
		infoForeground: "#0d1929",
	},

	terminal: {
		background: "#11100f",
		foreground: "#f2efec",
		cursor: "#ffad80",
		cursorAccent: "#21150f",
		selectionBackground: "rgba(255, 173, 128, 0.23)",

		black: "#11100f",
		red: "#ff8881",
		green: "#80d5aa",
		yellow: "#efca7a",
		blue: "#8cbdf8",
		magenta: "#d29cee",
		cyan: "#70ced2",
		white: "#e9e4e1",

		brightBlack: "#938c88",
		brightRed: "#ffa59d",
		brightGreen: "#9ce7bd",
		brightYellow: "#fbdd99",
		brightBlue: "#afd3ff",
		brightMagenta: "#e2b6f6",
		brightCyan: "#9fe1e1",
		brightWhite: "#ffffff",
	},

	editor: {
		syntax: {
			comment: "#aba5a0",
		},
	},
};
