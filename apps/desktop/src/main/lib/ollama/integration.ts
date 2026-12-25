// A single build boundary keeps the local runtime and its model downloads
// out of the Mac app. Shared wire types remain compatible with Windows peers.
export { createOllamaRouter } from "lib/trpc/routers/ollama";
export {
	ollamaSink,
	ollamaSource,
} from "../linked-devices/continuation/ollama-history";
export { ollamaSessions } from "./session-manager";
