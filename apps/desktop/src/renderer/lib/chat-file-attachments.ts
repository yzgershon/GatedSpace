import { detectImageMime } from "shared/image-attachments";

const INLINE_TEXT_BYTES = 200_000;
const TEXT_EXTENSION =
	/\.(txt|md|json|csv|ts|tsx|js|jsx|css|html|py|rs|go|sh|ps1|yaml|yml|toml|xml|sql|log)$/i;

const LINKED_FILE_HELP =
	"Attach an image or a text file up to 200 KB. For other files, use a path on the linked desktop.";

/** Only local agents can safely use a laptop path. For linked desktops,
 * show small text attachments in the draft before anything is sent. */
export async function resolveChatFile(
	file: File,
	getPath: "linked" | ((value: File) => string) = (value) =>
		window.webUtils?.getPathForFile(value) ?? "",
): Promise<
	{ kind: "image"; mime: string } | { kind: "reference"; text: string }
> {
	let path = "";
	try {
		if (getPath !== "linked") path = getPath(file);
	} catch {
		// Clipboard blobs have no on-disk path. Images and small text still work.
	}
	let mime: string | null;
	try {
		mime = await detectImageMime(file);
	} catch {
		// Explorer directories have a real path but cannot be read as a Blob.
		if (path && !file.type.startsWith("image/"))
			return { kind: "reference", text: path };
		if (getPath === "linked") throw new Error(LINKED_FILE_HELP);
		throw new Error(
			`Could not read ${file.name}. Save it to your computer and try again.`,
		);
	}
	if (mime) return { kind: "image", mime };
	if (path) return { kind: "reference", text: path };
	if (
		file.size <= INLINE_TEXT_BYTES &&
		(file.type.startsWith("text/") || TEXT_EXTENSION.test(file.name))
	) {
		const text = await file.text();
		if (getPath === "linked" && text.includes("\0"))
			throw new Error(LINKED_FILE_HELP);
		return {
			kind: "reference",
			text: `File: ${file.name}\n\`\`\`\n${text}\n\`\`\``,
		};
	}
	if (getPath === "linked") throw new Error(LINKED_FILE_HELP);
	throw new Error(
		`${file.name}: this file has no local path. Save it to your computer, then drag it here or use + to attach it.`,
	);
}

export function appendFileReference(current: string, reference: string) {
	return `${current}${current.trim() ? "\n\n" : ""}${reference}`;
}
