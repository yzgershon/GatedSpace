import { lstat, mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { ollamaPaneKey, ollamaTranscript } from "shared/ollama";
import { z } from "zod";
import { bufferSource, type HistoryOutput } from "./history";

export const ollamaLimit = 64 * 1024 * 1024;
const data = z
	.object({
		chat: ollamaTranscript,
		images: z.record(z.uuid(), z.string().base64()),
	})
	.strict();

function ids(chat: z.infer<typeof ollamaTranscript>) {
	if (
		chat.status === "working" ||
		!chat.messages.some((m) => m.role === "user")
	)
		throw new Error("Choose a saved, idle Ollama conversation.");
	return new Set(
		chat.messages.flatMap((m) => m.images?.map((i) => i.id) ?? []),
	);
}

export async function ollamaSource(root: string, key: string) {
	const dir = join(root, ollamaPaneKey.parse(key));
	let remaining = ollamaLimit;
	const records = new Map<string, string>();
	const signature = async (path: string) => {
		const s = await lstat(path, { bigint: true });
		if (
			!s.isFile() ||
			s.nlink !== 1n ||
			relative(path, await realpath(path)) ||
			s.size > ollamaLimit
		)
			throw new Error("Unsupported Ollama attachment.");
		return {
			size: Number(s.size),
			stamp: [s.dev, s.ino, s.size, s.mtimeNs].join(":"),
		};
	};
	const read = async (name: string) => {
		const path = join(dir, name);
		const { size, stamp } = await signature(path);
		remaining -= size;
		if (remaining < 0)
			throw new Error("Ollama chats with images must fit in 64 MiB.");
		records.set(path, stamp);
		return readFile(path);
	};
	const chat = ollamaTranscript.parse(
		JSON.parse((await read("chat.json")).toString("utf8")),
	);
	const images: Record<string, string> = {};
	for (const id of ids(chat)) images[id] = (await read(id)).toString("base64");
	const packet = Buffer.from(JSON.stringify({ chat, images }));
	if (packet.length > ollamaLimit)
		throw new Error("The Ollama transfer is larger than 64 MiB.");
	return bufferSource(packet, async () => {
		for (const [path, stamp] of records)
			if ((await signature(path)).stamp !== stamp)
				throw new Error("The Ollama conversation changed.");
	});
}

export function ollamaSink(
	root: string,
	key: string,
	bytes: number,
): HistoryOutput {
	if (bytes > ollamaLimit)
		throw new Error("The Ollama transfer is larger than 64 MiB.");
	const dir = join(root, ollamaPaneKey.parse(key));
	const buffers: Buffer[] = [];
	return {
		async push(value) {
			buffers.push(value);
		},
		async finish() {
			const { chat, images } = data.parse(
				JSON.parse(Buffer.concat(buffers).toString("utf8")),
			);
			const wanted = ids(chat);
			if (
				Object.keys(images).length !== wanted.size ||
				[...wanted].some((id) => !images[id])
			)
				throw new Error("Incomplete Ollama images.");
			await mkdir(root, { recursive: true, mode: 0o700 });
			if (relative(root, await realpath(root)))
				throw new Error("Choose an unlinked Ollama directory.");
			await mkdir(dir, { mode: 0o700 });
			for (const id of wanted)
				await writeFile(join(dir, id), Buffer.from(images[id], "base64"), {
					flag: "wx",
					mode: 0o600,
				});
			await writeFile(join(dir, "chat.json"), JSON.stringify(chat), {
				flag: "wx",
				mode: 0o600,
			});
			buffers.length = 0;
		},
		async abort() {
			buffers.length = 0;
		},
	};
}
