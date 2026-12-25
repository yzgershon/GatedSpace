/** Exercise the launcher and Chromium's saved layout in a disposable app profile. */
export async function checkPackagedLauncher(
	evaluate: (expression: string) => Promise<unknown>,
	waitFor: (expression: string, description: string) => Promise<void>,
) {
	const launcher = `[...document.querySelectorAll('button[aria-label="New group"], button[aria-label="New tab"]')].find(button => button.getClientRects().length && !button.disabled)`;
	await waitFor(`${launcher} !== undefined`, "Workspace tab launcher");
	await evaluate(`${launcher}.click(); true`);
	if (process.platform === "darwin") {
		const buttons = `[...document.querySelectorAll('[data-pane-active="true"] button')].filter(b => b.getClientRects().length)`;
		const agents = `${buttons}.map(b => b.dataset.firstRunAgent ?? "")`;
		const check = async () => {
			await waitFor(
				`["codex", "claude"].every(agent => ${agents}.some(name => name.includes(agent)))`,
				"Codex and Claude in the Mac launcher",
			);
			if (await evaluate(`${buttons}.some(b => /ollama/i.test(b.textContent))`))
				throw new Error("Unexpected Ollama option on Mac");
		};
		await check();
		await evaluate(
			"document.documentElement.dataset.launcherCheck = '1'; setTimeout(() => location.reload(), 50); true",
		);
		await waitFor(
			"!document.documentElement.dataset.launcherCheck",
			"Reload the Mac launcher",
		);
		await check();
		return;
	}
	// The launcher renders a separate "Local" badge next to the Ollama label.
	const option = `[...document.querySelectorAll('[data-pane-active="true"] button')].find(button => button.getClientRects().length && [...button.childNodes].some(node => node.nodeType === Node.TEXT_NODE && node.textContent.trim() === 'Ollama'))`;
	await waitFor(`${option} !== undefined`, "Ollama in the new tab launcher");
	await evaluate(`${option}.click(); true`);
	const pane = `document.querySelector('[data-pane-active="true"] .ollama-conversation')`;
	const ready = `${pane}?.querySelector('.ollama-welcome p')?.textContent`;
	await waitFor(
		`Boolean(${ready}) && !${ready}.includes('Checking local models')`,
		"Ollama model discovery",
	);
	const id = await evaluate(`${pane}.closest('[data-pane-id]').dataset.paneId`);
	if (typeof id !== "string" || !id) throw new Error("Missing Ollama pane ID");
	await evaluate(
		"document.documentElement.dataset.beforeOllamaReload = '1'; setTimeout(() => location.reload(), 50); true",
	);
	await waitFor(
		`!document.documentElement.dataset.beforeOllamaReload && ${pane}?.closest('[data-pane-id]')?.dataset.paneId === ${JSON.stringify(id)} && Boolean(${ready}) && !${ready}.includes('Checking local models')`,
		"Restore the same active Ollama pane after reload",
	);
	return id;
}
