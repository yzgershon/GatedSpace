import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readWorkspaceImage } from "./workspace-image";

test("only bounded raster files inside the selected workspace can be embedded", async () => {
	const dir = await mkdtemp(join(tmpdir(), "workspace-preview-"));
	const root = join(dir, "project");
	const png =
		"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=";
	try {
		await mkdir(root);
		const name = "my preview.PNG";
		const data = Buffer.from(png, "base64");
		await writeFile(join(root, name), data);
		await writeFile(join(dir, "outside.png"), data);
		await writeFile(join(root, "secret.png"), "<svg>not a screenshot</svg>");
		await writeFile(
			join(root, "huge.png"),
			Buffer.concat([data, Buffer.alloc(8 * 1024 * 1024)]),
		);
		await symlink(
			dir,
			join(root, "shortcut"),
			process.platform === "win32" ? "junction" : "dir",
		);
		for (const value of [name, `./${name}`, join(root, name)])
			expect(await readWorkspaceImage(root, value)).toBe(
				`data:image/png;base64,${png}`,
			);
		for (const value of [
			"huge.png",
			"missing.png",
			"secret.png",
			"../outside.png",
			join(dir, "outside.png"),
			"shortcut/outside.png",
			"//remote/share/photo.jpg",
			"C:local.png",
			"photo.exe:cover.png",
			"NUL.jpg",
			"page.svg",
			`sub/../${name}`,
		])
			expect(await readWorkspaceImage(root, value)).toBeNull();
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});
