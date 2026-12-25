/** Run only on an ephemeral CI runner, against the actual packaged executable. */
import { spawn, spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { ensureInitialGitCommit } from "../../../packages/shared/src/initial-git-commit";
import { checkPackagedLauncher } from "./lib/check-packaged-launcher";
import { checkPackagedMacAgents } from "./lib/check-packaged-mac-agents";
import { packagedRouteReload } from "./lib/packaged-navigation";

if (process.env.GITHUB_ACTIONS !== "true")
	throw new Error(
		"Packaged startup smoke test requires an ephemeral GitHub runner",
	);
const arch = process.env.TARGET_ARCH ?? process.arch;
const mac = process.platform === "darwin";
if (mac && !process.env.MAC_TEST_APP)
	throw new Error("Set MAC_TEST_APP to the app copied from the mounted DMG");
const unpacked = mac
	? resolve(process.env.MAC_TEST_APP ?? "", "Contents")
	: resolve(
			"release",
			arch === "arm64" ? "win-arm64-unpacked" : "win-unpacked",
		);
const exe = join(unpacked, mac ? "MacOS/GatedSpace" : "GatedSpace.exe");
const git = mac
	? "/usr/bin/git"
	: join(unpacked, "resources/resources/git/cmd/git.exe");
if (!existsSync(exe) || !existsSync(git))
	throw new Error("Packaged app or private Git missing");
const root = mkdtempSync(join(tmpdir(), "gatedspace-public-smoke-"));
const home = join(root, "app-home");
const project = join(root, "Friend project");
mkdirSync(project, { recursive: true });
const env: NodeJS.ProcessEnv = {
	...process.env,
	USERPROFILE: root,
	HOME: root,
	SUPERSET_HOME_DIR: home,
	APPDATA: join(root, "Roaming"),
	LOCALAPPDATA: join(root, "Local"),
	PATH: mac
		? "/usr/bin:/bin:/usr/sbin:/sbin"
		: `${process.env.SystemRoot}\\System32;${process.env.SystemRoot};${process.env.SystemRoot}\\System32\\WindowsPowerShell\\v1.0`,
	GIT_CONFIG_GLOBAL: join(root, "empty.gitconfig"),
	GIT_CONFIG_NOSYSTEM: "1",
};
env.Path = env.PATH;
for (const key of [
	"ELECTRON_RUN_AS_NODE",
	"NoDefaultCurrentDirectoryInExePath",
	"GIT_AUTHOR_NAME",
	"GIT_AUTHOR_EMAIL",
	"GIT_COMMITTER_NAME",
	"GIT_COMMITTER_EMAIL",
])
	delete env[key];
writeFileSync(env.GIT_CONFIG_GLOBAL ?? "", "");
const raw = async (args: string[]) => {
	const result = spawnSync(git, args, {
		cwd: project,
		env,
		encoding: "utf8",
		windowsHide: true,
	});
	if (result.status !== 0)
		throw new Error(
			result.stderr || result.error?.message || "Private Git failed",
		);
	return result.stdout;
};
await raw(["--version"]);
await raw(["init", "-b", "main"]);
writeFileSync(join(project, "keep.txt"), "existing work");
await raw(["add", "keep.txt"]);
await ensureInitialGitCommit({ raw });
if ((await raw(["ls-tree", "--name-only", "HEAD"])).trim())
	throw new Error("Initial checkpoint committed existing files");
if (!(await raw(["diff", "--cached", "--name-only"])).includes("keep.txt"))
	throw new Error("Initial checkpoint changed staged work");
console.log(
	mac
		? "PASS Apple Git with no configured identity preserves staged files"
		: "PASS private Git without system Git or configured identity; staged files preserved",
);

const port = 19000 + Math.floor(Math.random() * 10000);
const child = spawn(
	exe,
	[
		`--remote-debugging-port=${port}`,
		"--remote-debugging-address=127.0.0.1",
		`--user-data-dir=${join(root, "chromium")}`,
	],
	{ env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] },
);
let log = "";
child.stdout?.on("data", (data) => {
	log += data.toString();
});
child.stderr?.on("data", (data) => {
	log += data.toString();
});
let socket: WebSocket | undefined;
try {
	let target: { webSocketDebuggerUrl: string } | undefined;
	for (let i = 0; i < 120; i++) {
		if (child.exitCode !== null)
			throw new Error(`Packaged app exited during startup (${child.exitCode})`);
		try {
			const tabs = (await (
				await fetch(`http://127.0.0.1:${port}/json`, {
					signal: AbortSignal.timeout(1000),
				})
			).json()) as {
				type: string;
				url: string;
				webSocketDebuggerUrl: string;
			}[];
			// An empty Electron target may be visible before the application
			// commits its first document. Only inspect our packaged window.
			target = tabs.find(
				(tab) =>
					tab.type === "page" &&
					tab.url.startsWith("file:") &&
					tab.url.includes("/renderer/index.html"),
			);
		} catch {
			/* Wait for Chromium. */
		}
		if (target) break;
		await delay(1000);
	}
	if (!target) throw new Error("Packaged renderer did not start");
	socket = new WebSocket(target.webSocketDebuggerUrl);
	await new Promise<void>((ok, fail) => {
		socket?.addEventListener("open", () => ok(), { once: true });
		socket?.addEventListener(
			"error",
			() => fail(new Error("CDP connection failed")),
			{ once: true },
		);
	});
	let id = 0;
	const evaluate = (expression: string) =>
		new Promise<unknown>((ok, fail) => {
			const request = ++id;
			const timer = setTimeout(
				() => {
					socket?.removeEventListener("message", listener);
					fail(new Error("Renderer evaluation timed out"));
				},
				mac ? 30_000 : 10_000,
			);
			const listener = (event: MessageEvent) => {
				const reply = JSON.parse(String(event.data));
				if (reply.id !== request) return;
				clearTimeout(timer);
				socket?.removeEventListener("message", listener);
				if (reply.error || reply.result?.exceptionDetails)
					fail(new Error("Renderer evaluation failed"));
				else ok(reply.result?.result?.value);
			};
			socket?.addEventListener("message", listener);
			socket?.send(
				JSON.stringify({
					id: request,
					method: "Runtime.evaluate",
					params: { expression, returnByValue: true, awaitPromise: true },
				}),
			);
		});
	const ready = async () => {
		let lastText = "";
		for (let i = 0; i < 120; i++) {
			if (child.exitCode !== null)
				throw new Error("App closed during clean-profile check");
			const text = String(await evaluate("document.body?.innerText ?? ''"));
			lastText = text;
			if (text.includes("Your space to build") && text.includes("Open folder"))
				return;
			await delay(1000);
		}
		writeFileSync(
			resolve(`release/public-smoke-${arch}-screen.json`),
			JSON.stringify(
				{ url: await evaluate("location.href"), text: lastText },
				null,
				2,
			),
		);
		throw new Error("Clean profile did not reach public setup");
	};
	await ready();
	if (
		mac &&
		!(await evaluate(
			"document.body.textContent.includes('xcode-select --install')",
		))
	)
		throw new Error("Missing Git setup instructions for Finder launches");
	console.log(
		"PASS clean profile reaches setup with no GatedSpace/cloud sign-in",
	);
	// Exercise the fresh public onboarding overlay before checking the rest of
	// the app. No provider sign-in or inference is performed by this smoke test.
	const waitForSetup = async (label: string) => {
		for (let attempt = 0; attempt < 60; attempt++) {
			if (
				await evaluate(
					`document.querySelector('[role="dialog"]')?.textContent.includes(${JSON.stringify(label)})`,
				)
			)
				return;
			await delay(500);
		}
		throw new Error(`First-run setup did not show ${label}`);
	};
	const clickButton = async (label: string) => {
		const clicked = await evaluate(`(() => {
			const button = [...document.querySelectorAll('button')].find(button => button.textContent.trim() === ${JSON.stringify(label)});
			if (!button || button.disabled) return false;
			button.click(); return true;
		})()`);
		if (!clicked) throw new Error(`Setup button unavailable: ${label}`);
	};
	await waitForSetup("Make yourself at home");
	await clickButton(
		mac ? "Use this Mac without an account" : "Use this PC without an account",
	);
	await waitForSetup("Connect your first agent");
	await clickButton("Finish setup later · your progress is saved");
	console.log(
		"PASS first-run tour reaches agent setup without a cloud account",
	);
	const manifestFile = join(
		home,
		"host/00000000-0000-4000-8000-000000000002/manifest.json",
	);
	for (let i = 0; i < 80 && !existsSync(manifestFile); i++) await delay(250);
	if (!existsSync(manifestFile)) throw new Error("Local backend did not start");
	const manifest = JSON.parse(readFileSync(manifestFile, "utf8"));
	const plain = join(root, "Plain folder");
	mkdirSync(plain);
	writeFileSync(join(plain, "notes.txt"), "untouched");
	const response = await fetch(`${manifest.endpoint}/trpc/project.create`, {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			Authorization: `Bearer ${manifest.authToken}`,
		},
		body: JSON.stringify({
			json: {
				name: "Friend project",
				mode: { kind: "importLocal", repoPath: plain, initIfNeeded: true },
			},
		}),
	});
	const result = (await response.json()) as {
		result?: {
			data?: { json?: { mainWorkspaceId?: string; projectId?: string } };
		};
		error?: unknown;
	};
	if (!response.ok || !result.result?.data?.json?.mainWorkspaceId)
		throw new Error(`Local folder import failed: ${JSON.stringify(result)}`);
	if (readFileSync(join(plain, "notes.txt"), "utf8") !== "untouched")
		throw new Error("Folder contents changed");
	console.log(
		"PASS packaged backend opens a plain folder and creates its workspace",
	);
	const imported = result.result.data.json;
	const reopen = await fetch(`${manifest.endpoint}/trpc/project.setup`, {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			Authorization: `Bearer ${manifest.authToken}`,
		},
		body: JSON.stringify({
			json: {
				projectId: imported.projectId,
				mode: { kind: "import", repoPath: plain },
			},
		}),
	});
	const reopened = await reopen.json();
	if (
		!reopen.ok ||
		reopened.result?.data?.json?.mainWorkspaceId !== imported.mainWorkspaceId
	)
		throw new Error(`Local folder reopen failed: ${JSON.stringify(reopened)}`);
	console.log("PASS reopening a local folder keeps its existing workspace");
	const remoteAdded = spawnSync(
		git,
		[
			"-C",
			plain,
			"remote",
			"add",
			"origin",
			"https://github.com/example/local-project.git",
		],
		{ env, encoding: "utf8", windowsHide: true },
	);
	if (remoteAdded.status !== 0)
		throw new Error("Could not prepare remote discovery check");
	const discoveryInput = encodeURIComponent(
		JSON.stringify({
			json: { repoPath: plain, walkAllRemotes: true },
		}),
	);
	const discovery = await fetch(
		`${manifest.endpoint}/trpc/project.findByPath?input=${discoveryInput}`,
		{ headers: { Authorization: `Bearer ${manifest.authToken}` } },
	);
	const discovered = await discovery.json();
	const candidates = discovered.result?.data?.json?.candidates;
	if (
		!discovery.ok ||
		candidates?.length !== 1 ||
		candidates[0].id !== imported.projectId
	)
		throw new Error(
			`Local remote discovery failed: ${JSON.stringify(discovered)}`,
		);
	console.log(
		"PASS GitHub remote discovery stays local and reuses the project",
	);
	await evaluate(
		"localStorage.setItem('gatedspace:auth-mode','cloud'); location.hash='/workspaces'; true",
	);
	await evaluate("setTimeout(()=>location.reload(),50); true");
	await delay(1500);
	await ready();
	console.log(
		"PASS old cloud preference cannot strand public installs at sign-in",
	);
	const waitFor = async (expression: string, description: string) => {
		for (let attempt = 0; attempt < 60; attempt++) {
			if (child.exitCode !== null)
				throw new Error("Packaged app closed during Settings check");
			if (await evaluate(expression)) return;
			const text = String(await evaluate("document.body?.innerText ?? ''"));
			if (
				text.includes("Something went wrong") ||
				text.includes("TypeError:")
			) {
				throw new Error(`${description}: ${text.slice(-5000)}`);
			}
			await delay(500);
		}
		throw new Error(
			`${description}: ${String(await evaluate("document.body?.innerText ?? ''")).slice(-5000)}`,
		);
	};
	const navigate = async (path: string) => {
		await evaluate(packagedRouteReload(path));
		await delay(1500);
	};
	const selectedLayout = (label: string) =>
		`document.querySelector('button[aria-label="${label}"][aria-pressed="true"]') !== null`;
	await navigate("/settings/account");
	await waitFor(
		`document.body.innerText.includes('GatedSpace account') && document.body.innerText.includes('Agent accounts') && document.body.innerText.includes('Claude Code on this ${mac ? "Mac" : "PC"}') && document.body.innerText.includes('Codex on this ${mac ? "Mac" : "PC"}')`,
		"Public Account settings must offer real GatedSpace and agent connections",
	);
	if (
		await evaluate(
			`document.body.innerText.includes('local@gatedspace.local') || !!document.querySelector('[aria-label="Change avatar"]') || [...document.querySelectorAll('input')].some(input => input.value === 'local@gatedspace.local')`,
		)
	) {
		throw new Error(
			"Public Account settings exposed the internal local profile",
		);
	}
	console.log(
		"PASS public Account settings excludes the placeholder cloud profile",
	);
	if (mac)
		await checkPackagedMacAgents(
			evaluate,
			waitFor,
			() => navigate("/settings/account"),
			root,
		);
	await navigate("/settings/appearance");
	await waitFor(
		selectedLayout("Liquid Glass"),
		"Fresh public install must use Liquid Glass",
	);
	console.log(
		"PASS fresh public install selects Liquid Glass in Appearance Settings",
	);
	for (const label of ["VS Code Style", "Liquid Glass"]) {
		await evaluate(
			`document.querySelector('button[aria-label="${label}"]').click(); true`,
		);
		await waitFor(selectedLayout(label), `Switch to ${label}`);
		await navigate("/settings/appearance");
		await waitFor(selectedLayout(label), `Persist ${label} after reload`);
	}
	console.log("PASS both layout choices switch and survive reload");
	const { projectId, mainWorkspaceId } = result.result.data.json;
	if (!projectId) throw new Error("Imported project did not return its ID");
	await navigate(`/settings/projects/${encodeURIComponent(projectId)}`);
	await waitFor(
		`[...document.querySelectorAll('button')].some(button => button.textContent.trim() === 'Delete project' && !button.disabled)`,
		"Local project Settings must render with local owner controls",
	);
	console.log(
		"PASS project Settings renders local owner controls without a cloud auth hook crash",
	);
	await navigate(`/v2-workspace/${encodeURIComponent(mainWorkspaceId)}`);
	await waitFor(
		`[...document.querySelectorAll('[style]')].some(element => parseFloat(element.style.getPropertyValue('--gs-pane-radius')) > 0)`,
		"Workspace must render the Liquid Glass shell",
	);
	console.log(
		"PASS Liquid Glass workspace shell renders after leaving Settings",
	);
	await checkPackagedLauncher(evaluate, waitFor);
	console.log(
		mac
			? "PASS Mac launcher offers Codex and Claude without Ollama after reload"
			: "PASS New tab opens Ollama and restores it after reload",
	);
	writeFileSync(
		resolve(`release/public-smoke-${arch}.json`),
		JSON.stringify(
			{
				arch,
				passed: true,
				checks: [
					mac ? "apple-git" : "private-git",
					...(mac ? ["install-codex-cli", "install-claude-code"] : []),
					"clean-profile",
					"guided-first-run-without-cloud-account",
					"public-account-and-agent-settings",
					"local-backend",
					"plain-folder",
					"legacy-cloud-preference",
					"liquid-glass-fresh-default",
					"layout-switch-and-persist",
					"local-project-settings",
					"liquid-glass-workspace-shell",
					mac ? "mac-agent-launcher-no-ollama" : "open-and-restore-ollama-pane",
				],
			},
			null,
			2,
		),
	);
} catch (error) {
	// On a headless Mac an OS dialog can stall Chromium before CDP can
	// retrieve the page. Record only native frame names from our test app,
	// never print the profile, backend manifest, or full process arguments.
	if (
		mac &&
		child.pid &&
		child.exitCode === null &&
		error instanceof Error &&
		error.message === "Renderer evaluation timed out"
	) {
		const report = join(root, "startup.sample");
		const sampled = spawnSync(
			"/usr/bin/sample",
			[String(child.pid), "1", "25", "-file", report],
			{ timeout: 60_000, stdio: "ignore" },
		);
		if (sampled.status === 0 && existsSync(report)) {
			const lines =
				readFileSync(report, "utf8").split("Call graph:")[1]?.split("\n") ?? [];
			const nextThread = lines.findIndex(
				(line, i) => i > 1 && /Thread_/.test(line),
			);
			const frames = lines
				.slice(1, nextThread > 1 ? nextThread : 200)
				.filter(
					(line) =>
						line.includes("(in ") && !line.includes("(in Electron Framework)"),
				)
				.map((line) =>
					line
						.replace(/^[+!:|\s]*\d+\s+/, "")
						.split("  (in ")[0]
						.slice(0, 120),
				);
			console.error("Mac startup main thread", frames.slice(-24));
		}
	}
	process.exitCode = 1;
	throw error;
} finally {
	socket?.close();
	if (mac && child.exitCode === null) child.kill();
	else if (child.pid && child.exitCode === null)
		spawnSync("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"], {
			windowsHide: true,
			stdio: "ignore",
		});
	writeFileSync(resolve(`release/public-smoke-${arch}.log`), log);
}
