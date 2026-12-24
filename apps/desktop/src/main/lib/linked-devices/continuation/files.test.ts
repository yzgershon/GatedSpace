import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import {
	link,
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	rm,
	symlink,
	unlink,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { allowedFile, FileDigest, packetBytes, sha } from "./file-policy";
import { copyFileParts, FileReceiver, readVerified } from "./file-transfer";
import { approvedPath, bindRoot, WorkspaceTree } from "./files";
import { checkpoint, planFiles } from "./plan";

let root: string, a: WorkspaceTree, b: WorkspaceTree, receiver: FileReceiver;
const guard = () => {};
const put = async (tree: WorkspaceTree, name: string, body: string | Buffer) =>
	writeFile(join(tree.root.cwd, name), body);
const read = async (tree: WorkspaceTree, name: string) =>
	readFile(join(tree.root.cwd, name), "utf8");
beforeEach(async () => {
	root = await mkdtemp(join(tmpdir(), "gs-compare-"));
	const folder = async (name: string) => {
		await mkdir(join(root, name));
		return new WorkspaceTree(await bindRoot(name, join(root, name)), guard);
	};
	a = await folder("laptop");
	b = await folder("desktop");
	receiver = new FileReceiver(b.root, join(root, "restore"));
});
afterEach(async () => {
	a?.close();
	b?.close();
	await receiver?.close();
	if (root.startsWith(join(tmpdir(), "gs-compare-")))
		await rm(root, { force: true, recursive: true });
});

test("safe relative names only, independent of which side sends them", () => {
	for (const path of [
		"",
		"\\server",
		"C:/dev",
		".",
		"../x",
		"a//b",
		"foo./q",
		"p/.. /z",
		"._/CON",
		"evil:ads",
		"foo/PRN.txt",
		"COM¹",
		"DOCUME~1/z",
		".git/config",
		"_/.ssh/id_rsa",
		"secret.json",
		".env.prod",
		".env",
		"id_rsa",
		"nuget/cache/thing",
		"project/node_modules/a",
		"nested/from-laptop/raw",
		"AppData/User Data/file",
		"google-services.json",
		"Service-Account-897.json",
		"thing/.gatedspace-sync/file",
		"model.sqlite-wal",
		".claude/settings.json",
		"secret.pem",
		"..\u202edoc",
		"project/.env.local",
		"key.properties",
		"build/abc.txt",
		"a/credentials.json",
	])
		expect(allowedFile(path)).toBe(false);
	expect(allowedFile("project/src/some file.ts")).toBe(true);
	for (const path of [
		"example-runner-state/config.js",
		"filtrsoft-recovery-data/export.json",
		"Filtrsoft-Control/log.txt",
		"codex-helper-folder-security-before.json",
		"repair-codex-browser-sandbox.mjs",
		"AGENTS.md",
		"TWO-COMPUTER-WORKFLOW.md",
	])
		expect(allowedFile(path)).toBe(false);
	expect(allowedFile("project/src/runner-state.ts")).toBe(true);
});
test("line endings are compared as UTF-8 text only, including across chunks", () => {
	for (const text of ["x\r\ny", "x\r", "ג\r\nabc😀\r\n"]) {
		const d = new FileDigest();
		for (const x of Buffer.from(text)) d.update(Buffer.from([x]));
		expect(d.finish()).toEqual({
			hash: sha(text),
			content: sha(text.replaceAll("\r\n", "\n")),
		});
	}
	const binary = new FileDigest();
	binary.update(Buffer.from("\0\r\n"));
	expect(binary.finish()?.content).toBe(sha("\0\r\n"));
});
test("existing copies, ignored and private files never become one-sided updates", async () => {
	await put(a, "a.txt", "laptop");
	await put(b, "a.txt", "desktop");
	await put(b, ".gitignore", "*.txt\n");
	await put(b, ".gatedspaceignore", "no.md");
	await put(a, "no.md", "laptop");
	await put(b, "no.md", "desktop");
	await put(b, "unsafe.ts", `token = '${["sk", "A".repeat(38)].join("-")}'`);
	await put(a, "unsafe.ts", "ordinary");
	await put(b, "existing", "original");
	await mkdir(join(b.root.cwd, "From-Laptop"));
	await put(b, "From-Laptop/existing", "import");
	await put(a, "existing", "laptop");
	const left = await a.scan(guard),
		right = await b.scan(guard);
	expect(right.files.size).toBe(0);
	const items = planFiles(left, right, new Map());
	expect(items).toHaveLength(4);
	expect(items.every((item) => item.action === "excluded")).toBe(true);
	expect(right.overlaps.has("existing")).toBe(true);
	await expect(approvedPath(b.root, "brand-new.txt", true)).rejects.toThrow();
	await expect(approvedPath(b.root, "existing", true)).rejects.toThrow();
});
test("first comparison, one-sided edits, conflicts and deletion holds", async () => {
	await put(a, "test", "one\r\n");
	await put(b, "test", "one\n");
	await put(a, "both", "a");
	await put(b, "both", "b");
	await put(a, "gone", "g");
	await put(b, "gone", "g");
	const compare = async (base = new Map<string, string>()) =>
		planFiles(await a.scan(guard, true), await b.scan(guard, true), base);
	const initial = await compare();
	expect(initial.map((x) => x.action)).toEqual([
		"conflict",
		"equal",
		"lineEndings",
	]);
	const base = checkpoint(initial, new Map(), new Set(["test", "gone"]));
	await put(a, "test", "two\r\n");
	await unlink(join(b.root.cwd, "gone"));
	expect((await compare(base)).map((x) => x.action)).toEqual([
		"conflict",
		"missing",
		"laptop",
	]);
	await put(b, "test", "other\n");
	expect((await compare(base)).at(-1)?.action).toBe("conflict");
});
test("a new file never clobbers a different file created after scan", async () => {
	await put(a, "demo", "hello");
	const file = (await a.scan(guard)).files.get("demo");
	if (!file) throw new Error("missing test file");
	await put(b, "demo", "an edit");
	await expect(
		copyFileParts(
			file,
			null,
			(x) => readVerified(a, x, guard),
			(x) => receiver.accept(x, guard),
			guard,
		),
	).rejects.toThrow();
	expect(await read(b, "demo")).toBe("an edit");
	await put(a, "demo", "later");
	await expect(readVerified(a, { file, offset: 0 }, guard)).rejects.toThrow();
});
test("verified multi-packet replacement with prior content preserved, plus empty files", async () => {
	const body = randomBytes(packetBytes + 29);
	await put(a, "file.bin", body);
	await put(a, "empty", "");
	await put(b, "file.bin", "before");
	const files = await a.scan(guard);
	for (const file of files.files.values())
		await copyFileParts(
			file,
			file.path === "empty" ? null : sha("before"),
			(x) => readVerified(a, x, guard),
			(x) => receiver.accept(x, guard),
			guard,
		);
	expect((await readFile(join(b.root.cwd, "file.bin"))).equals(body)).toBe(
		true,
	);
	expect(await read(b, "empty")).toBe("");
	const versions = join(root, "restore", "versions");
	const [v] = await readdir(versions);
	expect(await readFile(join(versions, v ?? "", "original"), "utf8")).toBe(
		"before",
	);
});
test("reject hardlinks, junctions and tampered content", async () => {
	const outside = join(root, "outside");
	await mkdir(outside);
	await writeFile(join(outside, "name"), "other");
	await symlink(outside, join(b.root.cwd, "linked"), "junction");
	await link(join(outside, "name"), join(b.root.cwd, "hard"));
	await expect(approvedPath(b.root, "linked/name", true)).rejects.toThrow();
	await expect(approvedPath(b.root, "hard", true)).rejects.toThrow();
	expect((await b.scan(guard)).files.size).toBe(0);
	await put(a, "name", "source");
	const file = (await a.scan(guard)).files.get("name");
	if (!file) throw new Error("missing test file");
	await expect(
		copyFileParts(
			file,
			null,
			(x) => readVerified(a, x, guard),
			(x) =>
				receiver.accept(
					{ ...x, data: Buffer.from("forged").toString("base64") },
					guard,
				),
			guard,
		),
	).rejects.toThrow();
	await expect(read(b, "name")).rejects.toThrow();
});
