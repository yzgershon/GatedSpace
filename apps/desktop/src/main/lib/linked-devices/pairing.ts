import { randomUUID } from "node:crypto";
import type { LinkChallenge } from "shared/linked-devices";
import { comparisonCode, type Pin } from "./identity";
import type { NetworkNode } from "./network";
import {
	closeStream,
	type LinkSession,
	type LinkStream,
	peerIdentity,
	readFrames,
	writeFrame,
} from "./wire";

export interface PairResult {
	pin: Pin;
	machineId: string;
}
export class Pairing {
	readonly challenge: LinkChallenge;
	private readonly pin: Pin;
	private readonly timeout: ReturnType<typeof setTimeout>;
	private remoteConfirmed = false;
	private finished = false;
	private ready: boolean;

	constructor(
		private readonly stream: LinkStream,
		session: LinkSession,
		peer: NetworkNode,
		incoming: boolean,
		expiresAt: number,
		private readonly machineId: string,
		private readonly notify: () => void,
		private readonly finish: (result: PairResult | null) => void,
	) {
		const { socket, ip, fingerprint } = peerIdentity(session);
		if (ip !== peer.ip) throw new Error("Wrong pairing address.");
		this.pin = { id: peer.id, name: peer.name, fingerprint };
		this.ready = incoming;
		this.challenge = {
			id: randomUUID(),
			code: comparisonCode(socket),
			computer: { id: peer.id, name: peer.name },
			incoming,
			expiresAt,
			confirmed: false,
		};
		this.timeout = setTimeout(
			() => this.cancel(),
			Math.max(0, expiresAt - Date.now()),
		);
		this.stream.once("close", () => this.cancel());
		readFrames(stream, (text) => this.receive(text), 512);
		if (incoming) writeFrame(stream, "compare");
	}

	get visible() {
		return this.ready ? this.challenge : null;
	}

	confirm(id: string) {
		if (
			this.finished ||
			this.challenge.id !== id ||
			!this.ready ||
			Date.now() >= this.challenge.expiresAt
		)
			throw new Error("This pairing request expired. Start a new one.");
		this.challenge.confirmed = true;
		if (!this.challenge.incoming) writeFrame(this.stream, "confirmed");
		this.checkApproval();
		this.notify();
	}

	cancel() {
		if (this.finished) return;
		this.finished = true;
		clearTimeout(this.timeout);
		closeStream(this.stream);
		this.finish(null);
	}

	private receive(text: string) {
		if (this.finished || Date.now() >= this.challenge.expiresAt)
			return this.cancel();
		if (this.challenge.incoming && text === "confirmed") {
			this.remoteConfirmed = true;
			this.checkApproval();
		} else if (!this.challenge.incoming && text === "compare" && !this.ready) {
			this.ready = true;
			this.notify();
		} else if (
			!this.challenge.incoming &&
			text.startsWith("approved:") &&
			this.challenge.confirmed
		) {
			const machineId = text.slice("approved:".length);
			if (
				!/^[a-zA-Z0-9-]{1,48}$/.test(machineId) ||
				machineId === this.machineId
			)
				return this.cancel();
			this.complete(machineId);
		} else this.cancel();
	}

	private checkApproval() {
		if (
			!this.challenge.incoming ||
			!this.remoteConfirmed ||
			!this.challenge.confirmed
		)
			return;
		this.complete(this.machineId);
	}

	private complete(machineId: string) {
		this.finished = true;
		clearTimeout(this.timeout);
		try {
			this.finish({ pin: this.pin, machineId });
			if (this.challenge.incoming)
				writeFrame(this.stream, `approved:${machineId}`);
			this.stream.end();
		} catch {
			closeStream(this.stream);
			this.finish(null);
		}
	}
}
