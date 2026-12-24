import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { electronTrpcClient } from "renderer/lib/trpc-client";
import type { CodexItem } from "shared/codex-session/types";
import { linkedPane } from "shared/linked-devices";

/** Tool details mount when expanded. For inline images, wait until the
 * thumbnail is near the viewport rather than opening every capture at once. */
export function LinkedItem({
	sessionKey,
	threadId,
	itemId,
	turnId,
	imageIndex,
	children,
}: {
	sessionKey: string;
	threadId: string;
	itemId: string;
	turnId: string;
	imageIndex?: number;
	children: (item: CodexItem) => ReactNode;
}) {
	const placeholder = useRef<HTMLSpanElement>(null);
	const [visible, setVisible] = useState(imageIndex === undefined);
	useEffect(() => {
		if (visible || !placeholder.current) return;
		const observer = new IntersectionObserver(
			(entries) => {
				if (entries.some((entry) => entry.isIntersecting)) setVisible(true);
			},
			{ rootMargin: "250px" },
		);
		observer.observe(placeholder.current);
		return () => observer.disconnect();
	}, [visible]);
	const input = { key: sessionKey, threadId, itemId, turnId, imageIndex };
	const query = useQuery({
		queryKey: ["linked-codex-item", input],
		queryFn: () => electronTrpcClient.codexSession.linkedItem.query(input),
		enabled: visible && !!linkedPane(sessionKey),
		refetchOnWindowFocus: false,
		staleTime: Infinity,
		gcTime: 0,
		retry: false,
	});
	if (query.data) return children(query.data);
	if (query.error)
		return (
			<span className="codex-tool-error select-text cursor-text" role="alert">
				{query.error.message}{" "}
				<button type="button" onClick={() => void query.refetch()}>
					Retry
				</button>
			</span>
		);
	return (
		<span ref={placeholder} className="codex-image-unavailable">
			{imageIndex === undefined ? "Loading tool details…" : "Loading image…"}
		</span>
	);
}
