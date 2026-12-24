import { generateKeyPair, randomBytes, randomUUID } from "node:crypto";
import type { TLSSocket } from "node:tls";
import { promisify } from "node:util";
import { computerSchema } from "shared/linked-devices";
import { z } from "zod";

const identitySchema = z.object({
	cert: z.string().min(1),
	key: z.string().min(1),
});
const pinSchema = computerSchema.extend({
	fingerprint: z.string().regex(/^(?:[A-F0-9]{2}:){31}[A-F0-9]{2}$/),
});
export type Identity = z.infer<typeof identitySchema>;
export type Pin = z.infer<typeof pinSchema>;

export const profileSchema = z.object({
	version: z.literal(1),
	identity: identitySchema.nullable(),
	hosting: z.boolean(),
	keepAwake: z.boolean().optional(),
	client: pinSchema.nullable(),
	// The local data grant expires on revoke, even when the same laptop
	// later pairs again using its existing certificate.
	clientPairId: z.uuid().optional(),
	desktop: pinSchema
		.extend({
			machineId: z.string().min(1).max(256),
			// A new pairing, even to the same PC, needs a fresh offline cache.
			// This ID never participates in authentication or travels to the peer.
			cacheId: z.uuid().default(() => randomUUID()),
		})
		.nullable(),
});
export type LinkProfile = z.infer<typeof profileSchema>;
export const emptyProfile: LinkProfile = {
	version: 1,
	identity: null,
	hosting: false,
	client: null,
	desktop: null,
};

export async function newIdentity(): Promise<Identity> {
	const { privateKey, publicKey } = await promisify(generateKeyPair)("rsa", {
		modulusLength: 2048,
		publicKeyEncoding: { type: "spki", format: "pem" },
		privateKeyEncoding: { type: "pkcs8", format: "pem" },
	});
	// Keep certificate construction out of startup and use native key generation.
	const forge = (await import("node-forge")).default;
	const cert = forge.pki.createCertificate();
	cert.publicKey = forge.pki.publicKeyFromPem(publicKey);
	cert.serialNumber = `01${randomBytes(15).toString("hex")}`;
	cert.validity.notBefore = new Date(Date.now() - 86_400_000);
	cert.validity.notAfter = new Date(Date.now() + 3650 * 86_400_000);
	const subject = [
		{ name: "commonName", value: `GatedSpace ${cert.serialNumber}` },
	];
	cert.setSubject(subject);
	cert.setIssuer(subject);
	cert.setExtensions([
		{ name: "basicConstraints", cA: false },
		{ name: "keyUsage", digitalSignature: true },
		{ name: "extKeyUsage", serverAuth: true, clientAuth: true },
	]);
	cert.sign(forge.pki.privateKeyFromPem(privateKey), forge.md.sha256.create());
	return { key: privateKey, cert: forge.pki.certificateToPem(cert) };
}

// Both users compare this value locally. The code is specific to the live TLS
// connection, never sent over the wire or reused as an authentication token.
export function comparisonCode(socket: TLSSocket): string {
	const bytes = socket.exportKeyingMaterial(
		4,
		"EXPORTER-GatedSpace-pair-v1",
		Buffer.alloc(0),
	);
	return String(bytes.readUInt32BE(0) % 100_000_000).padStart(8, "0");
}
