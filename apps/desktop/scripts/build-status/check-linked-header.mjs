import assert from "node:assert/strict";
import { resolve } from "node:path";

// Exercise the real title bar, rail and session menu with simulated link data.
export async function checkLinkedHeader(page, url, output) {
	const widths = [1694, 1440, 1280, 1024, 900, 800, 640, 601, 600, 480, 400];
	const menu = page.getByRole("button", { name: "Desktop sessions" });
	const pane = page.locator("[data-preview-pane]");
	await page.setViewportSize({ width: widths[0], height: 900 });
	await page.goto(url);
	await page.locator(".gs-tabrail").waitFor();
	assert.equal(await menu.count(), 0);
	const localTop = (await pane.boundingBox()).y;
	await page.goto(`${url}/?desktop=ready`);
	await menu.waitFor();
	await page.locator(".gs-tabrail").waitFor();
	await page.getByText("Connected", { exact: true }).waitFor();
	for (const width of widths) {
		await page.setViewportSize({ width, height: 900 });
		const layout = await page.evaluate(async () => {
			// Let the measured brand and window controls settle after a resize.
			await new Promise((done) =>
				requestAnimationFrame(() => requestAnimationFrame(done)),
			);
			const selectors = [
				".topbar-left",
				".linked-host",
				".gs-tabrail",
				".linked-sessions",
				".topbar-actions",
			];
			return selectors.map((selector) => {
				const element = document.querySelector(selector);
				const { left, right, top, bottom } = element.getBoundingClientRect();
				return {
					left,
					right,
					center: (left + right) / 2,
					middle: (top + bottom) / 2,
				};
			});
		});
		assert.equal(
			(await pane.boundingBox()).y,
			localTop,
			`pane moved at ${width}`,
		);
		for (const [index, box] of layout.entries()) {
			assert.ok(
				box.left >= (layout[index - 1]?.right ?? 0) - 1 &&
					box.right <= width + 1,
				`linked controls overlap at ${width}: ${JSON.stringify(layout)}`,
			);
			assert.ok(Math.abs(box.middle - localTop / 2) < 1);
		}
		if (width > 580) assert.ok(Math.abs(layout[2].center - width / 2) < 1);
		const visibleTabs = await page.locator(".gs-tabrail-window").boundingBox();
		assert.ok(visibleTabs.width >= 36, `no space to switch tabs at ${width}`);
		await menu.click({ trial: true, timeout: 2500 });
		await page
			.getByRole("button", { name: "New group" })
			.click({ trial: true, timeout: 2500 });
		if (width === widths[0]) {
			assert.ok(await menu.getByText("Desktop sessions").isVisible());
			await page.screenshot({ path: resolve(output, "linked-header.png") });
		}
	}
	await menu.focus();
	await page.keyboard.press("Enter");
	await page.getByRole("menuitem", { name: "New Codex session" }).waitFor();
	assert.equal(await page.getByText("Unrelated").count(), 0);
	await page
		.getByRole("menuitem", { name: "Rename Notes", exact: true })
		.click();
	assert.equal(
		await page.locator("body").getAttribute("data-rename-target"),
		"linked_desktop_preview_pane-00000000-0000-4000-8000-000000000081",
	);
	await page
		.getByRole("menuitem", { name: "Rename Notes", exact: true })
		.waitFor({ state: "hidden" });
	await menu.click();
	await page
		.getByRole("menuitem")
		.filter({ hasText: "Notes" })
		.click({ timeout: 5000 });
	assert.equal(
		await page.locator("main").getAttribute("data-selection"),
		"pane-00000000-0000-4000-8000-000000000081",
	);
	// At minimum width, show both the app's offline warning and the link retry
	// alongside the build and update controls. The rail must still be usable.
	await page.goto(
		`${url}/?desktop=offline&offline&name=${"long-name-".repeat(10)}`,
	);
	await page.locator(".topbar-offline").waitFor();
	await page
		.getByRole("button", { name: "New group" })
		.click({ trial: true, timeout: 2500 });
	assert.ok(
		(await page.locator(".gs-tabrail-window").boundingBox()).width >= 36,
	);
	await menu.click();
	assert.equal(await page.getByRole("menuitem", { disabled: true }).count(), 6);
	await page.getByRole("menuitem", { name: "Rename Notes" }).waitFor();
	await page.keyboard.press("Escape");
	await page.getByRole("button", { name: /Retry connection/ }).click();
	assert.equal(await page.locator("body").getAttribute("data-retried"), "yes");
	await page.goto(`${url}/?desktop=stale`);
	await menu.click();
	assert.equal(await page.getByRole("menuitem", { disabled: true }).count(), 4);
	assert.equal(await page.getByText("Notes", { exact: true }).count(), 0);
	await page.setViewportSize({ width: widths[0], height: 900 });
	await page.goto(`${url}/?desktop=working`);
	await page.getByText("1 working", { exact: true }).waitFor();
	await menu.click();
	await page.getByRole("menuitem", { name: "New Codex session" }).click();
	assert.equal(
		await page.locator("main").getAttribute("data-selection"),
		"codex",
	);
	return { widths, localTop };
}
