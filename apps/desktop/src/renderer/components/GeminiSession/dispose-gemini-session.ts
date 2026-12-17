import { electronTrpcClient } from "renderer/lib/trpc-client";
import { linkedPane } from "shared/linked-devices";
import { forgetGeminiPane } from "./pane-state";

/** Closing the pane is what ends a Gemini session, as with Claude and Codex. */
export function disposeGeminiSession(key: string) {
	forgetGeminiPane(key);
	if (linkedPane(key)) return Promise.resolve();
	return electronTrpcClient.geminiSession.close
		.mutate({ key, forget: true })
		.catch(() => {});
}
