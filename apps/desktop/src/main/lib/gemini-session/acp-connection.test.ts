import { expect, test } from "bun:test";
import { AcpConnection, AcpError } from "./acp-connection";

function connection() {
	const written: Array<Record<string, unknown>> = [];
	const notifications: Array<[string, unknown]> = [];
	const requests: Array<[unknown, string, unknown]> = [];
	const garbage: string[] = [];
	const acp = new AcpConnection(
		(line) => {
			expect(line.endsWith("\n")).toBe(true);
			written.push(JSON.parse(line));
		},
		{
			notification: (method, params) => notifications.push([method, params]),
			request: (id, method, params) => requests.push([id, method, params]),
			garbage: (line) => garbage.push(line),
		},
	);
	return { acp, written, notifications, requests, garbage };
}

test("matches responses to requests across arbitrary chunking", async () => {
	const { acp, written } = connection();
	const first = acp.request("initialize", { protocolVersion: 1 });
	const second = acp.request("session/new", { cwd: "C:/x" });
	expect(written.map((m) => m.method)).toEqual(["initialize", "session/new"]);
	const reply = `${JSON.stringify({ jsonrpc: "2.0", id: written[1].id, result: { sessionId: "s1" } })}\r\n${JSON.stringify({ jsonrpc: "2.0", id: written[0].id, result: { protocolVersion: 1 } })}\n`;
	acp.receive(reply.slice(0, 17));
	acp.receive(reply.slice(17, 60));
	acp.receive(reply.slice(60));
	expect(await second).toEqual({ sessionId: "s1" });
	expect(await first).toEqual({ protocolVersion: 1 });
});

test("routes notifications and agent requests separately", () => {
	const { acp, notifications, requests, written } = connection();
	acp.receive(
		`${JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { a: 1 } })}\n${JSON.stringify({ jsonrpc: "2.0", id: 0, method: "session/request_permission", params: { b: 2 } })}\nnot json\n`,
	);
	expect(notifications).toEqual([["session/update", { a: 1 }]]);
	expect(requests).toEqual([[0, "session/request_permission", { b: 2 }]]);
	acp.respond(0, { outcome: { outcome: "cancelled" } });
	acp.respondError(7, -32601, "nope");
	expect(written).toEqual([
		{ jsonrpc: "2.0", id: 0, result: { outcome: { outcome: "cancelled" } } },
		{ jsonrpc: "2.0", id: 7, error: { code: -32601, message: "nope" } },
	]);
});

test("rejects with the agent's error and fails everything after close", async () => {
	const { acp, written, garbage } = connection();
	const failing = acp.request("session/load", {});
	acp.receive(
		`${JSON.stringify({ jsonrpc: "2.0", id: written[0].id, error: { code: -32602, message: "Invalid session" } })}\n`,
	);
	const error = (await failing.catch((e) => e)) as AcpError;
	expect(error).toBeInstanceOf(AcpError);
	expect(error.code).toBe(-32602);
	expect(error.message).toBe("Invalid session");

	const pending = acp.request("session/prompt", {});
	acp.close(new Error("Gemini exited."));
	await expect(pending).rejects.toThrow("Gemini exited.");
	await expect(acp.request("x", {})).rejects.toThrow("Gemini exited.");
	acp.notify("session/cancel", {});
	expect(written).toHaveLength(2);
	acp.receive("partial");
	acp.end();
	expect(garbage).toEqual(["partial"]);
});
