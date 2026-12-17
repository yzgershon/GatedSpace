import { lazy, Suspense } from "react";
import { workspaceImagePath } from "../../file-links";
import { SafeImage } from "./SafeImage";

const WorkspaceImage = lazy(() => import("./WorkspaceImage"));
export function SessionImage({ src, alt }: { src?: string; alt?: string }) {
	const path = workspaceImagePath(src);
	if (!path)
		return (
			<SafeImage
				src={src}
				alt={alt}
				className="max-w-full h-auto rounded-md my-4"
			/>
		);
	return (
		<Suspense fallback={<span>Loading image…</span>}>
			<WorkspaceImage
				key={path}
				path={path}
				alt={alt || path.split("/").pop() || "Workspace image"}
			/>
		</Suspense>
	);
}
