import { describe, expect, test } from "bun:test";
import { measureViewport, previewViewport } from "shared/preview-viewport";
import { previewLayout } from "./preview-layout";

describe("native browser preview layout", () => {
	test("the laptop sets the CSS viewport while the desktop fits the full raster in its bounds", () => {
		const viewport = measureViewport(810, 560, 2);
		for (const dpr of [1, 1.25, 2]) {
			const layout = previewLayout(
				{ left: 0, top: 0, width: 270, height: 500 },
				[{ left: 10, top: 0, width: 260, height: 500 }],
				"responsive",
				"portrait",
				viewport,
				viewport.density / dpr,
			);
			expect(layout.width).toBe(270);
			expect((layout.width / layout.transform) * dpr).toBeCloseTo(1620);
			expect((layout.height / layout.transform) * dpr).toBeCloseTo(1120);
			expect(layout.clipPath).toEndWith(`${10 / layout.transform}px)`);
		}
	});
	test("huge panels reduce raster density without changing breakpoints", () => {
		for (const width of [300, 600, 1280, 2410, 4060, 8100]) {
			for (const height of [150, 660, 1440, 2400, 6100]) {
				const viewport = measureViewport(width, height, 3);
				expect(previewViewport.safeParse(viewport).success).toBe(true);
				expect(viewport.width).toBe(Math.min(width, 4096));
			}
		}
	});
	test("fits desktop without cropping either dimension", () => {
		const layout = previewLayout(
			{ left: 100, top: 50, width: 640, height: 300 },
			[],
			"desktop",
			"portrait",
		);
		expect(layout.scale).toBe(0.375);
		expect(layout.width).toBe(480);
		expect(layout.height).toBe(300);
		expect(layout.left).toBe(180);
		expect(layout.top).toBe(50);
	});
	test("rotates S24 and retains its aspect ratio in narrow panels", () => {
		const rect = { left: 0, top: 0, width: 240, height: 500 };
		const portrait = previewLayout(rect, [], "galaxy-s24", "portrait");
		const landscape = previewLayout(rect, [], "galaxy-s24", "landscape");
		expect(portrait.width / portrait.height).toBeCloseTo(360 / 780);
		expect(landscape.width / landscape.height).toBeCloseTo(780 / 360);
		expect(portrait.height).toBeCloseTo(500);
		expect(landscape.width).toBe(240);
	});
	test("intersects every clipping ancestor during layout transitions", () => {
		const layout = previewLayout(
			{ left: 100, top: 100, width: 500, height: 500 },
			[
				{ left: 120, top: 90, width: 400, height: 450 },
				{ left: 0, top: 150, width: 1000, height: 200 },
			],
			"responsive",
			"portrait",
		);
		expect(layout.clipPath).toBe("inset(50px 80px 250px 20px)");
	});
	test("collapsed and out of view native surfaces stay hidden", () => {
		expect(
			previewLayout(
				{ left: 0, top: 0, width: 0, height: 0 },
				[],
				"galaxy-s24",
				"portrait",
			).visible,
		).toBe(false);
		expect(
			previewLayout(
				{ left: 100, top: 100, width: 400, height: 400 },
				[{ left: 0, top: 0, width: 50, height: 50 }],
				"responsive",
				"portrait",
			).visible,
		).toBe(false);
	});
});
