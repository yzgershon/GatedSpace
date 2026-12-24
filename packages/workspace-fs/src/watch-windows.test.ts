import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import {
	existsSync,
	mkdtempSync,
	rmdirSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

// Parcel checks for Watchman via _popen before falling back to Windows.
// Isolate the probe in a child with its own cwd, so this never modifies the
// test runner's PATH or needs a working Watchman installation.
test.skipIf(process.platform !== "win32")(
	"starting a Windows workspace watcher skips the command-shell probe",
	() => {
		const dir = mkdtempSync(path.join(tmpdir(), "workspace watch "));
		try {
			writeFileSync(
				path.join(dir, "watchman.cmd"),
				"@echo off\r\necho probe>probe.txt\r\nexit /b 1\r\n",
			);
			const entry = pathToFileURL(
				path.resolve(import.meta.dir, "watch.ts"),
			).href;
			execFileSync(
				process.execPath,
				[
					"-e",
					`
			import { FsWatcherManager } from ${JSON.stringify(entry)};
			const manager = new FsWatcherManager();
			const dispose = await manager.subscribe({ absolutePath: process.cwd(), recursive: true }, () => {});
			await dispose();
		`,
				],
				{
					cwd: dir,
					env: {
						...process.env,
						WATCHMAN_SOCK: "",
						PATH: dir + path.delimiter + process.env.PATH,
					},
					windowsHide: true,
					timeout: 8000,
				},
			);
			expect(existsSync(path.join(dir, "probe.txt"))).toBe(false);
		} finally {
			rmSync(path.join(dir, "watchman.cmd"), { force: true });
			rmSync(path.join(dir, "probe.txt"), { force: true });
			rmdirSync(dir);
		}
	},
	10000,
);
