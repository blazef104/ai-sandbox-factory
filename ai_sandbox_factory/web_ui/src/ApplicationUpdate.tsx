import { ExternalLink, X } from "lucide-react";
import { useEffect, useState } from "react";
import { api } from "./api";

interface Update {
	installed: string;
	available: string | null;
	command: string[];
	pipx: boolean;
	links: Record<string, string>;
	guidance: string;
}

export function useApplicationUpdate(connected: boolean) {
	const [update, setUpdate] = useState<Update | null>(null);
	useEffect(() => {
		if (!connected) return;
		let active = true;
		const controller = new AbortController();
		const check = async () => {
			try {
				const value = await api<Update>(
					"/api/application-update",
					undefined,
					controller.signal,
				);
				if (active) setUpdate(value);
			} catch {
				/* Keep the last known notice when the connection is unavailable. */
			}
		};
		void check();
		const timer = setInterval(() => void check(), 900000);
		return () => {
			active = false;
			controller.abort();
			clearInterval(timer);
		};
	}, [connected]);
	return connected ? update : null;
}

function ReleaseDetails({ update }: { update: Update }) {
	return (
		<>
			<div className="release-links">
				{Object.entries(update.links ?? {}).map(([label, url]) => (
					<a
						key={url}
						href={url}
						target="_blank"
						rel="noreferrer"
						aria-label={`${label} (opens in a new tab)`}
					>
						{label} <ExternalLink size={14} aria-hidden="true" />
					</a>
				))}
			</div>
			<span>{update.guidance}</span>
			{update.available ? (
				<span>
					{update.pipx ? (
						<>
							Run <code>{update.command.join(" ")}</code> in your terminal.
						</>
					) : (
						"Use your original installation method to update Factory."
					)}
				</span>
			) : null}
		</>
	);
}

export function ApplicationUpdate({ update }: { update: Update | null }) {
	const [dismissed, setDismissed] = useState<string>();
	if (!update?.available || dismissed === update.available) return null;
	return (
		<div
			className="application-update"
			aria-label="Factory update"
			role="status"
		>
			<strong>Factory {update.available} is available</strong>
			<button
				type="button"
				className="dismiss-opening"
				aria-label="Dismiss Factory update"
				onClick={() => setDismissed(update.available ?? undefined)}
			>
				<X size={18} aria-hidden="true" />
			</button>
			<ReleaseDetails update={update} />
		</div>
	);
}

export function ReleaseNotes({ update }: { update: Update | null }) {
	if (!update?.links) return null;
	return (
		<details className="factory-releases">
			<summary>Factory {update.installed} · Release notes</summary>
			<ReleaseDetails update={update} />
		</details>
	);
}
