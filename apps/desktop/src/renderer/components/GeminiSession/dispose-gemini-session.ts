import { electronTrpcClient } from "renderer/lib/trpc-client";

import { forgetGeminiPane } from "./pane-state";

/** Closing the pane is what ends a Gemini session, as with Claude and Codex. */
export function disposeGeminiSession(key: string) {
	forgetGeminiPane(key);
	return electronTrpcClient.geminiSession.close
		.mutate({ key, forget: true })
		.catch(() => {});
}
