import { execFileSync, spawnSync } from "node:child_process";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

// Runs on a clean disposable runner against the UI copied from the DMG. Stop
// at the provider account dialog. No identity, API key, or inference required.
export async function checkPackagedMacAgents(
	evaluate: (expression: string) => Promise<unknown>,
	waitFor: (expression: string, description: string) => Promise<void>,
	reload: () => Promise<void>,
	home: string,
) {
	if (process.platform !== "darwin" || process.env.GITHUB_ACTIONS !== "true")
		throw new Error("Mac agents check requires an ephemeral Mac runner");
	for (const [command, title] of [
		["codex", "Codex"],
		["claude", "Claude Code"],
	] as const) {
		const button = `document.querySelector('button[aria-label="Recheck ${title} installation"]')?.previousElementSibling`;
		await waitFor(
			`${button}?.textContent.trim() === "Install & connect" && !${button}.disabled`,
			`Fresh ${title} setup`,
		);
		await evaluate(`${button}.click(); true`);
		const install = `[...document.querySelectorAll('[role="dialog"] button')].find(b => b.textContent.trim() === "Install & continue")`;
		await waitFor(
			`Boolean(${install}) && document.querySelector('[role="dialog"]').textContent.includes("Set up ${title}")`,
			`${title} confirmation`,
		);
		await evaluate(`${install}.click(); true`);
		const deadline = Date.now() + 12 * 60_000;
		while (true) {
			const text = String(
				await evaluate(
					`document.querySelector('[role="dialog"]')?.innerText ?? ""`,
				),
			);
			if (text.includes(`Add ${title} account`)) break;
			if (text.includes("Retry installation") || Date.now() > deadline)
				throw new Error(
					`${title} installation did not reach account setup: ${text.slice(-500)}`,
				);
			await delay(1000);
		}
		const bin = join(home, ".local/bin", command);
		const options = {
			encoding: "utf8",
			env: { HOME: home, PATH: "/usr/bin:/bin:/usr/sbin:/sbin" },
			cwd: home,
			timeout: 30_000,
		} as const;
		const version = execFileSync(bin, ["--version"], options).trim();
		if (!version) throw new Error(`${title} version missing`);
		console.log("PASS native agent installation without sign-in", version);
		if (command === "claude") {
			const status = spawnSync(bin, ["auth", "status", "--json"], {
				...options,
				env: { ...options.env, CLAUDE_CONFIG_DIR: join(home, ".claude") },
			});
			if (status.status !== 1 || JSON.parse(status.stdout).loggedIn !== false)
				throw new Error("Could not confirm a signed-out Claude Code profile");
			console.log("PASS native Claude Code signed-out status");
		} else {
			const help = execFileSync(bin, ["app-server", "--help"], options);
			if (!help.includes("app-server"))
				throw new Error("Codex app-server unavailable");
			console.log("PASS native Codex app-server entry point");
		}
		await reload();
		await waitFor(
			`${button}?.textContent.trim() === "Connect account" && !${button}.disabled`,
			`${title} detection after reload`,
		);
	}
}
