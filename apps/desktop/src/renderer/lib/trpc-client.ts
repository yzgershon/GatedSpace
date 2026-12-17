import { createTRPCProxyClient } from "@trpc/client";
import type { AppRouter } from "lib/trpc/routers";
import superjson from "superjson";
import { ipcLink } from "trpc-electron/renderer";
import { electronTrpc } from "./electron-trpc";
import { linkedSessionLink } from "./linked-devices/session-link";
import { sessionIdLink } from "./session-id-link";
import { slowIpcLink } from "./slow-ipc-link";

/** Electron tRPC React client for React hooks (used by ElectronTRPCProvider). */
export const electronReactClient = electronTrpc.createClient({
	links: [
		sessionIdLink(),
		slowIpcLink(),
		linkedSessionLink(),
		ipcLink({ transformer: superjson }),
	],
});

/** Electron tRPC proxy client for imperative calls from stores/utilities. */
export const electronTrpcClient = createTRPCProxyClient<AppRouter>({
	links: [
		sessionIdLink(),
		slowIpcLink(),
		linkedSessionLink(),
		ipcLink({ transformer: superjson }),
	],
});
