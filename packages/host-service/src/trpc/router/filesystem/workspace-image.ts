import { lstat, open, realpath } from "node:fs/promises";
import { extname, isAbsolute, relative, resolve, sep } from "node:path";

const sizeLimit = 8 * 1024 * 1024;
const formats = new Map([
	[".png", "image/png"],
	[".jpg", "image/jpeg"],
	[".jpeg", "image/jpeg"],
	[".gif", "image/gif"],
	[".webp", "image/webp"],
]);
function matches(data: Buffer, mime: string) {
	switch (mime) {
		case "image/png":
			return data.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"));
		case "image/jpeg":
			return data[0] === 255 && data[1] === 216 && data[2] === 255;
		case "image/gif":
			return /^GIF8[79]a$/.test(data.toString("ascii", 0, 6));
		case "image/webp":
			return (
				data.toString("ascii", 0, 4) === "RIFF" &&
				data.toString("ascii", 8, 12) === "WEBP"
			);
		default:
			return false;
	}
}

// Session text is untrusted. Never resolve a share, device, alternate stream,
// or a symlink/junction on the way to a preview. Only return raster bytes.
export async function readWorkspaceImage(
	root: string,
	path: string,
): Promise<string | null> {
	const mime = formats.get(extname(path).toLowerCase());
	if (!mime || /^[\\/]{2}/.test(root) || /^[\\/]{2}/.test(path)) return null;
	const parts = path.replace(/^[a-z]:[\\/]/i, "").split(/[\\/]/);
	if (
		parts.some(
			(part) =>
				// biome-ignore lint/suspicious/noControlCharactersInRegex: Disallow control characters in file names.
				/[:\u0000-\u001f]/.test(part) ||
				(part !== "." && /[. ]$/.test(part)) ||
				/^(?:con|aux|prn|nul|com[0-9¹²³]|lpt[0-9¹²³]) *(?:\.|$)/i.test(part),
		)
	)
		return null;
	const file = resolve(root, path);
	const rel = relative(root, file);
	if (!rel || isAbsolute(rel) || rel === ".." || rel.startsWith(`..${sep}`))
		return null;
	try {
		let current = root;
		for (const part of rel.split(sep)) {
			current = resolve(current, part);
			const info = await lstat(current);
			if (
				info.isSymbolicLink() ||
				(current === file ? !info.isFile() : !info.isDirectory())
			)
				return null;
		}
		const canonicalRoot = await realpath(root);
		if (relative(canonicalRoot, await realpath(file)) !== rel) return null;
		const handle = await open(file, "r");
		try {
			const info = await handle.stat();
			if (!info.isFile() || info.size < 12 || info.size > sizeLimit)
				return null;
			const data = Buffer.alloc(info.size);
			let offset = 0;
			while (offset < data.length) {
				const { bytesRead } = await handle.read(
					data,
					offset,
					data.length - offset,
					offset,
				);
				if (!bytesRead) return null;
				offset += bytesRead;
			}
			return matches(data, mime)
				? `data:${mime};base64,${data.toString("base64")}`
				: null;
		} finally {
			await handle.close();
		}
	} catch {
		return null;
	}
}
