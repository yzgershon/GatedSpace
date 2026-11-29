/** Progress is grounded in completed GitHub steps, never a wall-clock animation. */
export function workflowProgress(
	jobs: Array<{
		name?: string;
		status?: string;
		steps?: Array<{ status: string }>;
	}>,
) {
	const steps = jobs.find((job) =>
		job.name?.includes("Build - Windows (x64)"),
	)?.steps;
	if (!steps?.length) return undefined;
	const releaseDone = jobs.some(
		(job) => job.name === "Create GitHub Release" && job.status === "completed",
	);
	return {
		completed:
			steps.filter((step) => step.status === "completed").length +
			Number(releaseDone),
		// Reserve draft creation and publication; built files are not an update yet.
		total: steps.length + 2,
		basis: "steps" as const,
	};
}
