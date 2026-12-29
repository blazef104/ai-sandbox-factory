import {
	ArrowDown,
	ArrowUp,
	ChevronLeft,
	ChevronRight,
	CircleCheck,
	CircleX,
	Info,
	Pause,
	Play,
	RefreshCw,
	ShieldAlert,
	X,
} from "lucide-react";
import {
	useCallback,
	useEffect,
	useId,
	useMemo,
	useRef,
	useState,
} from "react";
import { api, sessionHeaders } from "./api";
import type {
	ActivityEvent,
	ActivitySandbox,
	ActivitySnapshot,
	ActivitySource,
} from "./types";
import "./ActivityView.css";

const PAGE_SIZE = 25;
const MAX_DISPLAY = 1000;

const OUTCOME_META = {
	allowed: { label: "Allowed", icon: CircleCheck },
	denied: { label: "Denied", icon: ShieldAlert },
	error: { label: "Error", icon: CircleX },
	info: { label: "Info", icon: Info },
} as const;

export function formatBytes(value: number | null): string {
	if (value === null || value < 0) return "—";
	if (value < 1024) return `${value} B`;
	if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KiB`;
	return `${(value / (1024 * 1024)).toFixed(1)} MiB`;
}

function formatTime(value: string): string {
	const parsed = Date.parse(value);
	if (Number.isNaN(parsed)) return value;
	return new Date(parsed).toLocaleTimeString();
}

function eventTimestamp(value: string): number {
	const parsed = Date.parse(value);
	return Number.isNaN(parsed) ? Number.NEGATIVE_INFINITY : parsed;
}

export function compareActivityByTime(
	a: ActivityEvent,
	b: ActivityEvent,
): number {
	const diff = eventTimestamp(a.time) - eventTimestamp(b.time);
	return diff !== 0 ? diff : a.id - b.id;
}

export function mergeActivityEvents(
	current: ActivityEvent[],
	incoming: ActivityEvent[],
	maxItems = MAX_DISPLAY,
): ActivityEvent[] {
	if (!incoming.length) return current;
	const seen = new Set(current.map((event) => event.id));
	const added = incoming.filter((event) => !seen.has(event.id));
	if (!added.length) return current;
	const merged = [...current, ...added].sort(compareActivityByTime);
	return merged.length > maxItems ? merged.slice(-maxItems) : merged;
}

export function parseSseBlock(
	block: string,
): { event: string; data: string } | null {
	let event = "message";
	const dataLines: string[] = [];
	for (const line of block.split(/\r?\n/)) {
		if (!line || line.startsWith(":")) continue;
		const colon = line.indexOf(":");
		const field = colon === -1 ? line : line.slice(0, colon);
		const value = colon === -1 ? "" : line.slice(colon + 1).replace(/^ /, "");
		if (field === "event") event = value;
		else if (field === "data") dataLines.push(value);
	}
	if (!dataLines.length) return null;
	return { event, data: dataLines.join("\n") };
}

function OutcomeBadge({ outcome }: { outcome: ActivityEvent["outcome"] }) {
	const meta = OUTCOME_META[outcome] || OUTCOME_META.info;
	const Icon = meta.icon;
	return (
		<span className="activity-outcome" data-outcome={outcome}>
			<Icon size={15} aria-hidden="true" />
			{meta.label}
		</span>
	);
}

export function ActivityView() {
	const headingId = useId();
	const detailTitleId = useId();
	const [events, setEvents] = useState<ActivityEvent[]>([]);
	const [sandboxes, setSandboxes] = useState<ActivitySandbox[]>([]);
	const [sources, setSources] = useState<ActivitySource[]>([]);
	const [unrestricted, setUnrestricted] = useState<string[]>([]);
	const [streamErrors, setStreamErrors] = useState<string[]>([]);
	const [activeStreams, setActiveStreams] = useState(0);
	const [connection, setConnection] = useState<
		"connecting" | "live" | "paused" | "error"
	>("connecting");
	const [notice, setNotice] = useState("");
	const [dismissedNotice, setDismissedNotice] = useState("");
	const [paused, setPaused] = useState(false);
	const [sandboxFilter, setSandboxFilter] = useState("");
	const [sourceFilter, setSourceFilter] = useState("");
	const [outcomeFilter, setOutcomeFilter] = useState("");
	const [query, setQuery] = useState("");
	const [sortDir, setSortDir] = useState<"desc" | "asc">("desc");
	const [page, setPage] = useState(0);
	const [reconnectKey, setReconnectKey] = useState(0);
	const [selected, setSelected] = useState<ActivityEvent | null>(null);
	const detailDialog = useRef<HTMLDialogElement>(null);
	const detailTrigger = useRef<HTMLButtonElement | null>(null);
	const pausedRef = useRef(paused);
	pausedRef.current = paused;
	const pendingQueue = useRef<ActivityEvent[]>([]);

	const sourceLabels = useMemo(
		() => Object.fromEntries(sources.map((row) => [row.id, row.label])),
		[sources],
	);

	const applySnapshot = useCallback((snapshot: ActivitySnapshot) => {
		setSandboxes(snapshot.sandboxes);
		setSources(snapshot.sources);
		setUnrestricted(snapshot.unrestricted);
		setStreamErrors(snapshot.errors);
		setActiveStreams(snapshot.active_streams);
		if (pausedRef.current) {
			pendingQueue.current = mergeActivityEvents(
				pendingQueue.current,
				snapshot.events,
			);
			return;
		}
		setEvents((current) => mergeActivityEvents(current, snapshot.events));
	}, []);

	useEffect(() => {
		if (!paused && pendingQueue.current.length) {
			const buffered = pendingQueue.current;
			pendingQueue.current = [];
			setEvents((current) => mergeActivityEvents(current, buffered));
		}
	}, [paused]);

	useEffect(() => {
		const controller = new AbortController();
		let retryTimer: number | undefined;
		let cancelled = false;
		const attempt = reconnectKey;

		async function connect() {
			if (cancelled || attempt < 0) return;
			setConnection(pausedRef.current ? "paused" : "connecting");
			try {
				const response = await fetch("/api/activity/stream?limit=500", {
					method: "GET",
					headers: {
						Accept: "text/event-stream",
						...sessionHeaders(),
					},
					cache: "no-store",
					signal: controller.signal,
				});
				if (!response.ok || !response.body) {
					const fallback = await api<ActivitySnapshot>(
						"/api/activity?limit=500",
						undefined,
						controller.signal,
					);
					applySnapshot(fallback);
					throw new Error(
						`Live stream unavailable (HTTP ${response.status}). Showing the latest snapshot.`,
					);
				}
				setNotice("");
				setConnection(pausedRef.current ? "paused" : "live");
				const reader = response.body.getReader();
				const decoder = new TextDecoder();
				let buffer = "";
				while (!cancelled) {
					const { done, value } = await reader.read();
					if (done) break;
					buffer += decoder.decode(value, { stream: true });
					const blocks = buffer.split(/\r?\n\r?\n/);
					buffer = blocks.pop() ?? "";
					for (const block of blocks) {
						const parsed = parseSseBlock(block);
						if (!parsed) continue;
						try {
							const payload = JSON.parse(parsed.data);
							if (parsed.event === "snapshot") {
								applySnapshot(payload as ActivitySnapshot);
							} else if (parsed.event === "status") {
								setSandboxes(payload.sandboxes || []);
								setUnrestricted(payload.unrestricted || []);
								setStreamErrors(payload.errors || []);
								setActiveStreams(payload.active_streams || 0);
							} else if (parsed.event === "activity") {
								const item = payload as ActivityEvent;
								if (pausedRef.current) {
									pendingQueue.current = mergeActivityEvents(
										pendingQueue.current,
										[item],
									);
								} else {
									setEvents((current) => mergeActivityEvents(current, [item]));
								}
							}
						} catch {
							// Ignore malformed stream frames rather than disrupting live view.
						}
					}
				}
				if (!cancelled) {
					setConnection("error");
					setNotice(
						"Live activity stream disconnected. Reconnecting automatically.",
					);
					retryTimer = window.setTimeout(connect, 3000);
				}
			} catch (error) {
				if (cancelled || controller.signal.aborted) return;
				setConnection("error");
				setNotice(
					error instanceof Error
						? error.message
						: "Could not connect to the live activity stream.",
				);
				retryTimer = window.setTimeout(connect, 5000);
			}
		}

		void connect();
		return () => {
			cancelled = true;
			controller.abort();
			if (retryTimer !== undefined) window.clearTimeout(retryTimer);
		};
	}, [applySnapshot, reconnectKey]);

	useEffect(() => {
		if (selected) detailDialog.current?.showModal();
		else if (detailTrigger.current?.isConnected) {
			detailTrigger.current.focus({ preventScroll: true });
			detailTrigger.current = null;
		}
	}, [selected]);

	const filtered = useMemo(() => {
		const needle = query.trim().toLocaleLowerCase();
		const rows = events.filter((event) => {
			if (sandboxFilter && event.sandbox !== sandboxFilter) return false;
			if (sourceFilter && event.source !== sourceFilter) return false;
			if (outcomeFilter && event.outcome !== outcomeFilter) return false;
			if (needle) {
				const haystack = [
					event.sandbox,
					event.agent,
					event.source,
					event.outcome,
					event.method,
					event.destination,
					String(event.status ?? ""),
					event.request_id,
					event.detail,
				]
					.join(" ")
					.toLocaleLowerCase();
				if (!haystack.includes(needle)) return false;
			}
			return true;
		});
		return [...rows].sort((a, b) =>
			sortDir === "desc"
				? compareActivityByTime(b, a)
				: compareActivityByTime(a, b),
		);
	}, [events, sandboxFilter, sourceFilter, outcomeFilter, query, sortDir]);

	const pages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
	const currentPage = Math.min(page, pages - 1);
	const visibleRows = filtered.slice(
		currentPage * PAGE_SIZE,
		(currentPage + 1) * PAGE_SIZE,
	);
	const displayState = paused
		? "paused"
		: connection === "live"
			? "live"
			: connection === "error"
				? "error"
				: "connecting";
	const stateLabel =
		displayState === "live"
			? `Live · ${activeStreams} ${activeStreams === 1 ? "stream" : "streams"}`
			: displayState === "paused"
				? `Paused${pendingQueue.current.length ? ` · ${pendingQueue.current.length} queued` : ""}`
				: displayState === "error"
					? "Disconnected"
					: "Connecting…";
	const visibleNotice = notice && dismissedNotice !== notice ? notice : "";

	return (
		<section aria-labelledby={headingId} className="activity-view">
			<h2 id={headingId} className="visually-hidden">
				Live external activity
			</h2>

			{visibleNotice ? (
				<div
					className="notice navigation-notice dismissible-notice"
					role="alert"
				>
					<span>{visibleNotice}</span>
					<button
						type="button"
						className="dismiss-notice"
						aria-label="Dismiss activity notice"
						onClick={() => setDismissedNotice(visibleNotice)}
					>
						<X size={18} aria-hidden="true" />
					</button>
				</div>
			) : null}

			{unrestricted.length ? (
				<div className="notice navigation-notice" role="status">
					<span>
						Unrestricted networking bypasses the egress gateway for{" "}
						<strong>{unrestricted.join(", ")}</strong>. Direct traffic from
						those containers does not appear here.
					</span>
				</div>
			) : null}

			{streamErrors.length ? (
				<div className="notice navigation-notice" role="status">
					<span>
						Some sandboxes could not be monitored: {streamErrors.join(" · ")}
					</span>
				</div>
			) : null}

			<div className="activity-toolbar">
				<label>
					<span>Search activity</span>
					<input
						type="search"
						placeholder="Host, method, route or request ID…"
						value={query}
						onChange={(event) => {
							setQuery(event.target.value);
							setPage(0);
						}}
					/>
				</label>
				<label>
					<span>Sandbox</span>
					<select
						value={sandboxFilter}
						onChange={(event) => {
							setSandboxFilter(event.target.value);
							setPage(0);
						}}
					>
						<option value="">All sandboxes</option>
						{sandboxes.map((row) => (
							<option key={row.name} value={row.name}>
								{row.name} ({row.status})
							</option>
						))}
					</select>
				</label>
				<label>
					<span>Source</span>
					<select
						value={sourceFilter}
						onChange={(event) => {
							setSourceFilter(event.target.value);
							setPage(0);
						}}
					>
						<option value="">All sources</option>
						{sources.map((row) => (
							<option key={row.id} value={row.id}>
								{row.label}
							</option>
						))}
					</select>
				</label>
				<label>
					<span>Outcome</span>
					<select
						value={outcomeFilter}
						onChange={(event) => {
							setOutcomeFilter(event.target.value);
							setPage(0);
						}}
					>
						<option value="">All outcomes</option>
						<option value="allowed">Allowed</option>
						<option value="denied">Denied</option>
						<option value="error">Error</option>
						<option value="info">Info</option>
					</select>
				</label>
				<div className="activity-actions">
					<button
						type="button"
						onClick={() => setPaused((current) => !current)}
					>
						{paused ? (
							<>
								<Play size={16} aria-hidden="true" />
								Resume
							</>
						) : (
							<>
								<Pause size={16} aria-hidden="true" />
								Pause
							</>
						)}
					</button>
					{connection === "error" ? (
						<button
							type="button"
							onClick={() => {
								setDismissedNotice("");
								setReconnectKey((key) => key + 1);
							}}
						>
							<RefreshCw size={16} aria-hidden="true" />
							Reconnect
						</button>
					) : null}
				</div>
			</div>

			<div className="activity-status-bar">
				<span className="activity-connection" data-state={displayState}>
					{stateLabel}
				</span>
				<span role="status">
					{filtered.length
						? `${currentPage * PAGE_SIZE + 1}–${Math.min(
								(currentPage + 1) * PAGE_SIZE,
								filtered.length,
							)}`
						: "0"}{" "}
					of {filtered.length} events
				</span>
			</div>

			<div className="table-wrap activity-table">
				<table aria-label="External connections and interactions">
					<thead>
						<tr>
							<th
								scope="col"
								className="activity-time"
								aria-sort={sortDir === "desc" ? "descending" : "ascending"}
							>
								<button
									type="button"
									className="activity-sort-button"
									aria-label={
										sortDir === "desc"
											? "Time, newest first. Activate to sort oldest first."
											: "Time, oldest first. Activate to sort newest first."
									}
									onClick={() => {
										setSortDir((current) =>
											current === "desc" ? "asc" : "desc",
										);
										setPage(0);
									}}
								>
									Time
									{sortDir === "desc" ? (
										<ArrowDown size={14} aria-hidden="true" />
									) : (
										<ArrowUp size={14} aria-hidden="true" />
									)}
								</button>
							</th>
							<th scope="col" className="activity-sandbox">
								Sandbox
							</th>
							<th scope="col" className="activity-source">
								Source
							</th>
							<th scope="col">Destination</th>
							<th scope="col" className="activity-outcome">
								Outcome
							</th>
							<th scope="col" className="activity-status">
								HTTP
							</th>
							<th scope="col" className="activity-bytes">
								Bytes
							</th>
							<th scope="col" className="activity-action">
								Details
							</th>
						</tr>
					</thead>
					<tbody>
						{visibleRows.length ? (
							visibleRows.map((row) => (
								<tr key={row.id}>
									<td className="activity-time">{formatTime(row.time)}</td>
									<td className="activity-sandbox">{row.sandbox}</td>
									<td className="activity-source">
										{sourceLabels[row.source] || row.source}
									</td>
									<td className="activity-destination">
										{row.method ? (
											<span className="activity-method">{row.method}</span>
										) : null}
										{row.destination || "—"}
									</td>
									<td className="activity-outcome">
										<OutcomeBadge outcome={row.outcome} />
									</td>
									<td className="activity-status">{row.status ?? "—"}</td>
									<td className="activity-bytes">{formatBytes(row.bytes)}</td>
									<td className="activity-action">
										<button
											type="button"
											onClick={(event) => {
												detailTrigger.current = event.currentTarget;
												setSelected(row);
											}}
										>
											View
										</button>
									</td>
								</tr>
							))
						) : (
							<tr>
								<td colSpan={8}>
									{events.length
										? "No events match the current filters."
										: "No external activity captured yet. Start a restricted sandbox to see gateway and companion connections here."}
								</td>
							</tr>
						)}
					</tbody>
				</table>
			</div>

			{pages > 1 ? (
				<nav className="pager activity-pager" aria-label="Activity pagination">
					<button
						type="button"
						className="activity-page-button"
						aria-label="Previous page"
						title="Previous page"
						disabled={currentPage === 0}
						onClick={() => setPage((current) => Math.max(0, current - 1))}
					>
						<ChevronLeft size={18} aria-hidden="true" />
					</button>
					<span className="activity-page-label">
						Page {currentPage + 1} of {pages}
					</span>
					<button
						type="button"
						className="activity-page-button"
						aria-label="Next page"
						title="Next page"
						disabled={currentPage >= pages - 1}
						onClick={() =>
							setPage((current) => Math.min(pages - 1, current + 1))
						}
					>
						<ChevronRight size={18} aria-hidden="true" />
					</button>
				</nav>
			) : null}

			<dialog
				ref={detailDialog}
				className="modal collection-details"
				aria-labelledby={detailTitleId}
				onCancel={(event) => {
					event.preventDefault();
					setSelected(null);
				}}
				onClose={() => setSelected(null)}
			>
				<header className="modal-heading">
					<h2 id={detailTitleId}>Activity details</h2>
					<button
						type="button"
						className="icon-button"
						aria-label="Close activity details"
						onClick={() => setSelected(null)}
					>
						<X size={18} aria-hidden="true" />
					</button>
				</header>
				<div className="modal-body">
					{selected ? (
						<dl className="activity-detail-list">
							<dt>Time</dt>
							<dd>{selected.time}</dd>
							<dt>Sandbox</dt>
							<dd>
								{selected.sandbox} ({selected.agent})
							</dd>
							<dt>Source</dt>
							<dd>{sourceLabels[selected.source] || selected.source}</dd>
							<dt>Container</dt>
							<dd>{selected.container}</dd>
							<dt>Outcome</dt>
							<dd>
								<OutcomeBadge outcome={selected.outcome} />
							</dd>
							<dt>Method</dt>
							<dd>{selected.method || "—"}</dd>
							<dt>Destination</dt>
							<dd className="activity-destination">
								{selected.destination || "—"}
							</dd>
							<dt>HTTP status</dt>
							<dd>{selected.status ?? "—"}</dd>
							<dt>Duration</dt>
							<dd>
								{selected.duration_ms !== null
									? `${selected.duration_ms} ms`
									: "—"}
							</dd>
							<dt>Bytes</dt>
							<dd>{formatBytes(selected.bytes)}</dd>
							<dt>Request ID</dt>
							<dd>{selected.request_id || "—"}</dd>
							<dt>Details</dt>
							<dd>{selected.detail || "—"}</dd>
						</dl>
					) : null}
				</div>
			</dialog>
		</section>
	);
}
