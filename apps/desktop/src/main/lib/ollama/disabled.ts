import { router } from "lib/trpc";

// The Mac package has no local-model IPC procedures or session manager.
export const createOllamaRouter = () => router({});
function unavailable(): never {
	throw new Error("This session provider is unavailable on this Mac.");
}
export const ollamaSessions = { isBusy: unavailable };
export const ollamaSource = unavailable;
export const ollamaSink = unavailable;
