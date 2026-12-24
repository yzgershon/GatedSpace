import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { darkTheme } from "./ember";

function luminance(hex: string) {
	const rgb = [1, 3, 5].map((start) => {
		const srgb = Number.parseInt(hex.slice(start, start + 2), 16) / 255;
		return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
	});
	return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
}

test("Dark links, status labels and text stay legible on the conversation, sidebar and menus", () => {
	const ui = darkTheme.ui;
	expect(ui.primary).not.toBe(ui.foreground);
	for (const surface of [
		ui.background,
		ui.card,
		ui.popover,
		ui.sidebar,
		ui.muted,
		ui.accent,
	]) {
		for (const ink of [
			ui.primary,
			ui.foreground,
			ui.mutedForeground,
			ui.info,
			ui.success,
			ui.warning,
			ui.destructive,
		]) {
			expect(
				(luminance(ink ?? "") + 0.05) / (luminance(surface) + 0.05),
			).toBeGreaterThanOrEqual(4.5);
		}
	}
	expect(
		(luminance(ui.primary) + 0.05) / (luminance(ui.primaryForeground) + 0.05),
	).toBeGreaterThanOrEqual(4.5);
});

test("the initial Dark paint and Ollama use the same colors as the theme selector", () => {
	const css = readFileSync(
		resolve(import.meta.dir, "../../../renderer/globals.css"),
		"utf8",
	);
	const tokens = css.match(/:root,\s*\.ollama-dark-surface\s*\{([^}]+)\}/)?.[1];
	expect(tokens).toBeDefined();
	for (const [key, value] of Object.entries(darkTheme.ui)) {
		const token = key.replace(/[A-Z0-9]/g, (part) => `-${part.toLowerCase()}`);
		expect(tokens).toContain(`--${token}: ${value};`);
	}
});
