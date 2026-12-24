import { expect, test } from "bun:test";
import type { LinkedCall } from "shared/linked-devices";
import type { PreviewFrame } from "shared/linked-preview";
import { type PreviewState, streamPreview } from "./preview-stream";

const target = {
	workspaceId: "dev",
	key: `pane-${crypto.randomUUID()}`,
	provider: "codex" as const,
	sessionId: "thread",
	tabId: `agent-browser-${crypto.randomUUID()}`,
};
const frame: PreviewFrame = {
	page: crypto.randomUUID(),
	label: "Saved preview",
	image: "data:image/jpeg;base64,YQ==",
	digest: "a".repeat(64),
	back: false,
	forward: false,
};
function setup(viewport?: { width: number; height: number; density: number }) {
	const calls: LinkedCall[] = [];
	const display: PreviewState[] = [];
	const errors: string[] = [];
	const pending: Array<{
		resolve: (value: unknown) => void;
		reject: (reason: unknown) => void;
	}> = [];
	const stream = streamPreview(
		"desktop",
		target,
		(op) => {
			calls.push(op);
			return new Promise((resolve, reject) =>
				pending.push({ resolve, reject }),
			);
		},
		(state) => display.push(state),
		(message) => errors.push(message),
		viewport,
	);
	return { stream, calls, pending, display, errors };
}

test("a laptop drag discards old frames and inputs, debounces, and pulls the final viewport once", async () => {
	const start = { width: 400, height: 600, density: 2 };
	const next = { ...start, width: 870 };
	const { stream, calls, pending, display } = setup(start);
	try {
		expect(calls[0].input).toMatchObject({ viewport: start });
		stream.resize({ ...start, width: 500 });
		stream.resize(next);
		pending[0].resolve(frame);
		await Bun.sleep(95);
		expect(display).toHaveLength(0);
		expect(calls).toHaveLength(2);
		expect(calls[1].input).toMatchObject({ viewport: next });
		pending[1].resolve({ ...frame, image: "data:image/png;base64,YQ==" });
		await Promise.resolve();
		expect(display[0]?.frame?.image).toStartWith("data:image/png;");
		stream.input(frame.page, {
			type: "scroll",
			x: 0.3,
			y: 0.5,
			deltaX: 0,
			deltaY: 25,
		});
		stream.resize({ ...next, density: 1.25 });
		stream.input(frame.page, { type: "click", x: 0.3, y: 0.5 });
		stream.resize(start);
		await Bun.sleep(120);
		expect(calls.map((call) => call.path)).toEqual(
			Array(3).fill("linkedPreview.frame"),
		);
		expect(calls[2].input).toMatchObject({
			viewport: start,
			previous: undefined,
		});
		stream.resize(next);
		pending[2].reject(new Error("stale"));
		await Promise.resolve();
		expect(display).toHaveLength(1);
	} finally {
		stream.stop();
	}
});

test("older hosts never receive an unsupported viewport field", () => {
	const { stream, calls } = setup();
	stream.stop();
	expect(calls[0].input).not.toHaveProperty("viewport");
});

test("stopping a hidden or disconnected preview ignores late frames and scheduled refreshes", async () => {
	const { stream, calls, pending, display } = setup();
	stream.retry();
	stream.retry();
	expect(calls).toHaveLength(1);
	stream.stop();
	pending[0].resolve(frame);
	await Bun.sleep(80);
	stream.retry();
	stream.input(frame.page, { type: "click", x: 0.5, y: 0.5 });
	expect(display).toHaveLength(0);
	expect(calls).toHaveLength(1);
});

test("ignore a stale page, never queue duplicate clicks and never retry a failed input", async () => {
	const { stream, display, pending, calls, errors } = setup();
	try {
		pending[0].resolve(frame);
		await Promise.resolve();
		expect(display[0]?.frame).toEqual(frame);
		stream.input("stale", { type: "back" });
		expect(calls).toHaveLength(1);
		const click = { type: "click" as const, x: 0.3, y: 0.4 };
		stream.input(frame.page, click);
		stream.input(frame.page, click);
		expect(calls).toHaveLength(2);
		expect(calls[1].input).toMatchObject({
			...target,
			action: click,
			page: frame.page,
		});
		pending[1].reject(new Error("disconnected"));
		await Bun.sleep(85);
		expect(errors).toEqual(["disconnected"]);
		expect(calls.map((c) => c.path)).toEqual([
			"linkedPreview.frame",
			"linkedPreview.action",
			"linkedPreview.frame",
		]);
		expect(calls[2].input).toMatchObject({ previous: frame.digest });
		const next = crypto.randomUUID();
		pending[2].resolve({ ...frame, page: next, image: undefined });
		await Promise.resolve();
		expect(display.at(-1)?.frame).toMatchObject({
			page: next,
			image: frame.image,
		});
		stream.input(frame.page, click);
		expect(calls).toHaveLength(3);
	} finally {
		stream.stop();
	}
});

test("coalesce wheel bursts and discard unsent movement on unmount", async () => {
	const { stream, pending, calls } = setup();
	try {
		pending[0].resolve(frame);
		await Promise.resolve();
		const wheel = {
			type: "scroll" as const,
			x: 0.2,
			y: 0.4,
			deltaX: 0,
			deltaY: 950,
		};
		stream.input(frame.page, wheel);
		stream.input(frame.page, wheel);
		await Bun.sleep(104);
		expect(calls[1].input).toMatchObject({
			action: { ...wheel, deltaY: 1600 },
		});
		pending[1].resolve({ ok: true });
		await Promise.resolve();
		stream.input(frame.page, wheel);
		stream.stop();
		await Bun.sleep(105);
		expect(calls).toHaveLength(2);
	} finally {
		stream.stop();
	}
});

test("fail closed on partial frames, then request a fresh image", async () => {
	const { stream, display, calls, pending } = setup();
	try {
		pending[0].resolve({ ...frame, image: undefined });
		await Promise.resolve();
		expect(display[0]?.error).toContain("complete");
		stream.input(frame.page, { type: "reload" });
		expect(calls).toHaveLength(1);
		stream.retry();
		await Bun.sleep(20);
		expect(calls[1].input).toMatchObject({ previous: undefined });
		pending[1].resolve(frame);
		await Promise.resolve();
		expect(display.at(-1)?.frame).toEqual(frame);
	} finally {
		stream.stop();
	}
});
