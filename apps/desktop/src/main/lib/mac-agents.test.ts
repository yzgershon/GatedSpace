import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { findMacAgent, installMacAgent } from "./mac-agents";

test("Finder can launch both native agents without inheriting a login shell PATH", () => {
	const home = "/Users/Mac Owner";
	for (const agent of ["claude", "codex"] as const) {
		const binary = `${home}/.local/bin/${agent}`;
		const path = `.:/usr/bin:/bin:${home}/.superset/bin:${home}/.superset-dev/bin`;
		const lookup = (file: string) =>
			file.includes(".superset") || file === binary;
		expect(findMacAgent(agent, path, home, lookup)).toBe(binary);
		expect(findMacAgent(agent, path, home, () => false)).toBeUndefined();
		for (const dir of ["/opt/homebrew/bin", "/usr/local/bin", "/custom/bin"]) {
			const file = `${dir}/${agent}`;
			expect(findMacAgent(agent, `${dir}:${path}`, home, () => true)).toBe(
				file,
			);
		}
	}
});

test("discovery never treats a custom GatedSpace shell wrapper as an installed tool", () => {
	const previous = process.env.SUPERSET_HOME_DIR;
	try {
		process.env.SUPERSET_HOME_DIR = "/Users/Mac Owner/Custom Home";
		expect(
			findMacAgent(
				"claude",
				"/Users/Mac Owner/Custom Home/bin",
				"/Users/Mac Owner",
				(file) => file.includes("Custom Home"),
			),
		).toBeUndefined();
	} finally {
		if (previous === undefined) delete process.env.SUPERSET_HOME_DIR;
		else process.env.SUPERSET_HOME_DIR = previous;
	}
});

for (const agent of ["claude", "codex"] as const) {
	test(`${agent} uses HTTPS then runs the completed download with a clean environment`, async () => {
		const calls: string[] = [];
		let script = "";
		await installMacAgent(
			agent,
			new AbortController().signal,
			async (command, args, opts) => {
				calls.push(command);
				if (calls.length === 1) {
					expect(args.at(-1)).toBe(
						agent === "codex"
							? "https://chatgpt.com/codex/install.sh"
							: "https://claude.ai/install.sh",
					);
					expect(args[args.indexOf("--proto-redir") + 1]).toBe("=https");
					script = args[args.indexOf("--output") + 1];
					expect(script).toEndWith("install.sh");
				} else {
					expect(args).toEqual([script]);
					expect(opts.env?.PATH).toBe("/usr/bin:/bin:/usr/sbin:/sbin");
					expect(opts.env?.CODEX_NON_INTERACTIVE).toBe(
						agent === "codex" ? "1" : undefined,
					);
					expect(opts.env?.OPENAI_API_KEY).toBeUndefined();
					expect(opts.env?.ANTHROPIC_API_KEY).toBeUndefined();
				}
				return { stdout: "", stderr: "" };
			},
		);
		expect(calls).toEqual([
			"/usr/bin/curl",
			agent === "codex" ? "/bin/sh" : "/bin/bash",
		]);
		expect(existsSync(script)).toBe(false);
	});
}

test("a cancelled or incomplete Mac download never starts a shell", async () => {
	for (const cancel of [true, false]) {
		const stop = new AbortController();
		const calls: string[] = [];
		const pending = installMacAgent("codex", stop.signal, async (command) => {
			calls.push(command);
			if (!cancel) throw new Error("offline");
			stop.abort();
			return { stdout: "", stderr: "" };
		});
		await expect(pending).rejects.toThrow();
		expect(calls).toEqual(["/usr/bin/curl"]);
	}
});
