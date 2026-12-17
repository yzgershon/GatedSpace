import { execFile } from "node:child_process";
import { isIPv4 } from "node:net";
import { join } from "node:path";
import { promisify } from "node:util";
import type { NearbyComputer } from "shared/linked-devices";
import { z } from "zod";

export interface NetworkNode extends NearbyComputer {
	ip: string;
}
export interface LinkNetwork {
	self: NetworkNode;
	peers: NetworkNode[];
}

const nodeSchema = z.object({
	ID: z.string().min(1).max(128),
	HostName: z.string().min(1).max(128),
	TailscaleIPs: z.array(z.string()),
	Online: z.boolean().default(false),
	OS: z.string().default(""),
});

function toNode(node: z.infer<typeof nodeSchema>): NetworkNode | null {
	const ip = node.TailscaleIPs.find((value) => {
		const [first, second] = value.split(".").map(Number);
		return isIPv4(value) && first === 100 && second >= 64 && second < 128;
	});
	if (!ip) return null;
	return { id: node.ID, name: node.HostName, online: node.Online, ip };
}

export function parseNetwork(status: unknown): LinkNetwork {
	const data = z
		.object({
			BackendState: z.string(),
			Self: nodeSchema,
			Peer: z.record(z.string(), z.unknown()).nullish(),
		})
		.safeParse(status);
	if (!data.success || data.data.BackendState !== "Running")
		throw new Error("Connect to Tailscale on this computer first.");
	const self = toNode(data.data.Self);
	if (!self) throw new Error("This computer needs a Tailscale IPv4 address.");
	const peers = Object.values(data.data.Peer ?? {}).flatMap((value) => {
		const parsed = nodeSchema.safeParse(value);
		if (
			!parsed.success ||
			!["windows", "linux", "macos", "darwin"].includes(
				parsed.data.OS.toLowerCase(),
			)
		)
			return [];
		const peer = toNode(parsed.data);
		return peer && peer.id !== self.id && peer.ip !== self.ip ? [peer] : [];
	});
	return { self, peers };
}

export async function readNetwork(): Promise<LinkNetwork> {
	const cli =
		process.platform === "win32"
			? join(
					process.env.ProgramW6432 ||
						process.env.ProgramFiles ||
						"C:\\Program Files",
					"Tailscale",
					"tailscale.exe",
				)
			: process.platform === "darwin"
				? "/Applications/Tailscale.app/Contents/MacOS/Tailscale"
				: "/usr/bin/tailscale";
	let result: unknown;
	try {
		const { stdout } = await promisify(execFile)(cli, ["status", "--json"], {
			windowsHide: true,
			timeout: 6000,
			maxBuffer: 8 * 1024 * 1024,
		});
		result = JSON.parse(stdout);
	} catch {
		throw new Error(
			"Open Tailscale and sign in on both computers, then refresh.",
		);
	}
	return parseNetwork(result);
}
