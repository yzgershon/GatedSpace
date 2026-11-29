import type { GeminiImage } from "shared/gemini-session";

export const geminiDrafts = new Map<
	string,
	{ text: string; images: GeminiImage[] }
>();
const titles = new Map<string, string>();
const listeners = new Map<string, Set<() => void>>();
export const geminiTitle = (key: string) => titles.get(key) ?? "Gemini";
export function publishGeminiTitle(key: string, title: string) {
	if (geminiTitle(key) === title) return;
	titles.set(key, title);
	for (const listener of listeners.get(key) ?? []) listener();
}
export function subscribeGeminiTitle(key: string, callback: () => void) {
	const callbacks = listeners.get(key) ?? new Set<() => void>();
	callbacks.add(callback);
	listeners.set(key, callbacks);
	return () => {
		callbacks.delete(callback);
		if (!callbacks.size) listeners.delete(key);
	};
}
export function forgetGeminiPane(key: string) {
	geminiDrafts.delete(key);
	titles.delete(key);
	listeners.delete(key);
}
