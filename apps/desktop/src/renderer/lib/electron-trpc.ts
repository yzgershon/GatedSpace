import { createTRPCReact } from "@trpc/react-query";
import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "lib/trpc/routers";
import { createContext } from "react";

/**
 * tRPC React client for Electron IPC communication with main process.
 * For desktop-specific operations: workspaces, terminal, auth, etc.
 */
export const electronTrpc = createTRPCReact<AppRouter>({
	abortOnUnmount: true,
	// Workspace panes nest an HTTP provider. Desktop hooks must always resolve IPC.
	context: createContext<unknown>(null),
});

export type ElectronRouterOutputs = inferRouterOutputs<AppRouter>;
