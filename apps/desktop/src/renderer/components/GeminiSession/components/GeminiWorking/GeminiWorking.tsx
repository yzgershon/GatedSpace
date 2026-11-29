import { useEffect, useState } from "react";
import { usePresetIcon } from "renderer/assets/app-icons/preset-icons";
import { formatDuration } from "renderer/components/CodexSession/components/CodexTranscript/activity";

export function GeminiWorking({ startedAt }: { startedAt?: number }) {
	const icon = usePresetIcon("gemini");
	const [now, setNow] = useState(Date.now);
	useEffect(() => {
		const timer = window.setInterval(() => setNow(Date.now()), 1000);
		return () => window.clearInterval(timer);
	}, []);
	return (
		<div className="gemini-working">
			<span className="gemini-constellation" aria-hidden="true">
				{icon ? <img src={icon} alt="" /> : <i />}
				<i />
				<i />
			</span>
			<output>Gemini is thinking</output>
			{startedAt !== undefined && (
				<span className="gemini-elapsed" aria-hidden="true">
					{formatDuration(Math.max(0, now - startedAt))}
				</span>
			)}
		</div>
	);
}
