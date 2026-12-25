// Run inside the installed app's own Electron ABI with no development resolution.
const assert = require("node:assert/strict");
const { createRequire } = require("node:module");
const { join } = require("node:path");

const app = process.env.MAC_TEST_APP;
assert(app && process.platform === "darwin" && process.versions.electron);
assert.equal(process.arch, process.env.TARGET_ARCH);
const root = join(app, "Contents/Resources/app.asar");
const load = createRequire(join(root, "package.json"));
for (const name of [
	"better-sqlite3",
	"libsql",
	"@parcel/watcher",
	"@ast-grep/napi",
	"@duckdb/node-bindings",
	"node-pty",
	"native-keymap",
]) {
	assert(load.resolve(name).startsWith(`${root}/node_modules/`), name);
	load(name);
	console.log("PASS native load", name);
}
const Database = load("better-sqlite3");
const db = new Database(":memory:");
assert.equal(db.prepare("select 42").pluck().get(), 42);
db.close();

const pty = load("node-pty").spawn(
	"/bin/zsh",
	["-fc", "printf gatedspace-terminal"],
	{
		cwd: process.env.RUNNER_TEMP,
		env: { PATH: "/usr/bin:/bin" },
	},
);
const timer = setTimeout(() => {
	pty.kill();
	throw new Error("Packaged terminal did not exit");
}, 15000);
let output = "";
pty.onData((text) => {
	output += text;
});
pty.onExit(({ exitCode }) => {
	clearTimeout(timer);
	assert.equal(exitCode, 0);
	assert.match(output, /gatedspace-terminal/);
	console.log("PASS native SQLite query and interactive zsh PTY");
});
