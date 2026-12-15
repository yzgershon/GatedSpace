import { expect, test } from "bun:test";
import { WorkspaceClientProvider } from "@superset/workspace-client";
import { QueryClient } from "@tanstack/react-query";
import { observable } from "@trpc/server/observable";
import { renderToStaticMarkup } from "react-dom/server";
import { electronTrpc } from "./electron-trpc";

test("Ollama uses desktop queries and subscriptions inside the workspace HTTP provider", async () => {
	const calls: string[] = [];
	const stopped: string[] = [];
	const desktop = electronTrpc.createClient({
		links: [
			() =>
				({ op }) =>
					observable((observer) => {
						calls.push(op.path);
						if (op.type === "query") {
							observer.next({ result: { data: [] } });
							observer.complete();
						}
						return () => stopped.push(op.path);
					}),
		],
	});
	let getPaneClient!: () => typeof desktop;
	function Probe() {
		const { client } = electronTrpc.useUtils();
		getPaneClient = () => client;
		return null;
	}
	renderToStaticMarkup(
		<electronTrpc.Provider client={desktop} queryClient={new QueryClient()}>
			<WorkspaceClientProvider
				cacheKey="ollama-test"
				hostUrl="http://localhost.invalid"
			>
				<Probe />
			</WorkspaceClientProvider>
		</electronTrpc.Provider>,
	);
	const { ollama } = getPaneClient();
	const stream = ollama.stream.subscribe({ key: "test-pane" }, {});
	const downloads = ollama.downloads.subscribe(undefined, {});
	try {
		expect(await ollama.models.query()).toEqual([]);
		expect(calls).toEqual([
			"ollama.stream",
			"ollama.downloads",
			"ollama.models",
		]);
	} finally {
		stream.unsubscribe();
		downloads.unsubscribe();
	}
	expect(stopped).toContain("ollama.stream");
	expect(stopped).toContain("ollama.downloads");
});
