import { LoaderCircle } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api } from "./api";
import { ControlFields } from "./Fields";
import {
	activeProviders,
	chosenModel,
	clearedModel,
	compatible,
	type Discovery,
	type Edits,
	effective,
	type Model,
	providers,
	refreshModels,
} from "./guided";
import type { Control, Value, Values } from "./types";
import { useActionError } from "./useActionError";

function Results({
	models,
	values,
	select,
}: {
	models: Model[];
	values: Values;
	select: (model: Model) => void;
}) {
	const [filter, setFilter] = useState("");
	const [page, setPage] = useState(0);
	const visible = models.filter((m) =>
		[m.name, m.id, m.port]
			.join(" ")
			.toLowerCase()
			.includes(filter.trim().toLowerCase()),
	);
	const size = 8;
	const pages = Math.ceil(visible.length / size);
	const current = Math.max(0, Math.min(page, pages - 1));
	return (
		<fieldset className="guided-results">
			<legend>Choose a chat model</legend>
			<div className="guided-pair">
				<label>
					<span>Filter models</span>
					<input
						type="search"
						value={filter}
						onChange={(event) => {
							setFilter(event.target.value);
							setPage(0);
						}}
						placeholder="Name, ID or port"
					/>
				</label>
				<span role="status">
					{visible.length} of {models.length} models
				</span>
			</div>
			<div className="guided-options">
				{visible.slice(current * size, (current + 1) * size).map((m) => (
					<label key={`${m.port}:${m.id}`}>
						<input
							type="radio"
							name="local-chat-model"
							value={m.id}
							disabled={m.stale}
							checked={
								values.local_chat_model === m.id &&
								values.local_chat_port === String(m.port)
							}
							onChange={() => select(m)}
						/>
						<span>
							<strong>{m.name}</strong>
							<span>
								{m.name !== m.id && `${m.id} · `}Local · Port {m.port}
								{m.stale && " · Previous result, unavailable"}
							</span>
						</span>
					</label>
				))}
				{!visible.length && (
					<p>No matches. Clear the filter to see all models.</p>
				)}
			</div>
			{pages > 1 && (
				<div className="guided-pair">
					<button
						type="button"
						disabled={!current}
						onClick={() => setPage(current - 1)}
					>
						Previous
					</button>
					<span>
						Page {current + 1} of {pages}
					</span>
					<button
						type="button"
						disabled={current + 1 >= pages}
						onClick={() => setPage(current + 1)}
					>
						Next
					</button>
				</div>
			)}
		</fieldset>
	);
}

interface Props {
	busy: boolean;
	setBusy: (busy: boolean) => void;
	values: Values;
	controls: Control[];
	edits: Edits;
	patch: (values: Values) => void;
	change: (section: string, key: string, value: Value) => void;
}

function LocalModels({
	values,
	controls,
	edits,
	patch,
	change,
	busy,
	setBusy,
}: Props) {
	const [result, setResult] = useState<Discovery | null>(null);
	const [error, setError, errorRef] = useActionError<HTMLParagraphElement>();
	const epoch = useRef(0);
	const ports = String(values.saved_ports || values.local_model_ports || "");
	const localKey = controls.find(
		(c) => c.id === `local-key:${values.local_model_ports}`,
	);
	useEffect(
		() => () => {
			++epoch.current;
			setBusy(false);
		},
		[setBusy],
	);
	function complete(current: Discovery | null) {
		const { result: updated, grant } = refreshModels(result, current, values);
		setResult(updated);
		if (grant !== values.local_model_ports)
			patch({ local_model_ports: grant, saved_ports: ports });
	}
	async function find() {
		if (!ports.trim()) {
			setError("Enter a local model port, for example 8000.");
			return;
		}
		const owner = ++epoch.current;
		setBusy(true);
		setError("");
		try {
			const data = await api<Discovery>("/api/creation/models", { ports });
			if (epoch.current !== owner) return;
			complete(data);
		} catch (reason) {
			if (epoch.current === owner) {
				complete(null);
				setError(String(reason));
			}
		} finally {
			if (epoch.current === owner) setBusy(false);
		}
	}
	return (
		<>
			<div className="guided-pair">
				<label htmlFor="find-model-ports">
					<span>Local model ports</span>
					<input
						id="find-model-ports"
						value={ports}
						placeholder="e.g. 8000"
						aria-describedby="port-help"
						onKeyDown={(e) => {
							if (e.key === "Enter" && !busy) void find();
						}}
						onChange={(event) => {
							++epoch.current;
							setBusy(false);
							setResult(null);
							setError("");
							patch({ ...clearedModel, saved_ports: event.target.value });
						}}
					/>
				</label>
				<button type="button" onClick={() => void find()} disabled={busy}>
					{busy && <LoaderCircle size={16} className="spin" />}Find models
				</button>
			</div>
			<p className="field-help" id="port-help">
				Check only these ports on this computer. Separate ports with commas.
			</p>
			{busy && <p role="status">Looking for local chat models…</p>}
			{error && (
				<p role="alert" ref={errorRef} tabIndex={-1} className="error">
					{error}
				</p>
			)}
			<fieldset disabled={busy}>
				{result?.errors.map((issue) => (
					<div key={issue.port} className="guided-warning" role="status">
						{issue.message}
						{issue.needs_key &&
							String(issue.port) !== values.local_model_ports && (
								<button
									type="button"
									onClick={() => patch(chosenModel(issue.port, ""))}
								>
									Add key for port {issue.port}
								</button>
							)}
					</div>
				))}
				{result?.models.length ? (
					<Results
						models={result.models}
						values={values}
						select={(m) => patch(chosenModel(m.port, m.id))}
					/>
				) : null}
				{values.local_chat_model && (
					<p className="field-help" role="status">
						<strong>
							{values.local_model_ports ? "Selected" : "Unavailable"} ·{" "}
							{String(values.local_chat_model)} · Port{" "}
							{String(values.local_chat_port)}
						</strong>
						<span>
							{values.local_model_ports
								? " · Other models on this server may be accessible."
								: " · Run Find models again or choose another model."}
						</span>
					</p>
				)}
			</fieldset>
			{localKey &&
				(!values.local_chat_model ||
					effective(localKey, edits, "credential") !== "later") && (
					<>
						<ControlFields
							control={localKey}
							edits={edits}
							onChange={change}
							showHeading={false}
						/>
						<p>
							{!values.local_chat_model &&
								"Choose a model after startup in Models. "}
							Keys entered here stay out of the draft.
						</p>
					</>
				)}
		</>
	);
}

export function GuidedModel(props: Props) {
	const { values, controls, patch, edits, change } = props;
	const source = String(values.simple_source || "local");
	const [selected] = activeProviders(controls, edits);
	const choices = providers(controls).filter(
		(c) =>
			compatible(c, values.primary_agent) &&
			c.id.startsWith(source === "plugin" ? "model-provider:" : "hosted:"),
	);
	const unavailable = selected && !compatible(selected, values.primary_agent);
	function selectProvider(id: string) {
		if (selected && selected.id !== id) change(selected.id, "enabled", false);
		if (id) change(id, "enabled", true);
	}
	const hosted = source === "hosted";
	return (
		<>
			<div className="guided-select">
				<label htmlFor="guided-source">Model source</label>
				<select
					id="guided-source"
					value={source}
					onChange={(event) => {
						selectProvider("");
						patch({ ...clearedModel, simple_source: event.target.value });
					}}
				>
					<option value="local">Local server</option>
					<option value="hosted">Hosted API</option>
					<option value="plugin">Installed plugin</option>
				</select>
			</div>
			{unavailable && (
				<p role="status" className="guided-warning">
					{selected.label} cannot serve this agent. Choose a compatible
					connection, or switch back to the original agent.
				</p>
			)}
			{source === "local" ? (
				<LocalModels {...props} />
			) : choices.length ? (
				<>
					<div className="guided-select">
						<label htmlFor="guided-provider">
							{hosted ? "Provider" : "Compatible provider"}
						</label>
						<select
							id="guided-provider"
							value={unavailable ? "" : selected?.id || ""}
							onChange={(e) => selectProvider(e.target.value)}
						>
							<option value="">Choose…</option>
							{choices.map((c) => (
								<option key={c.id} value={c.id}>
									{c.label}
								</option>
							))}
						</select>
					</div>
					{selected && !unavailable && (
						<>
							<p className="guided-warning">
								Prompts and relevant file content can go to {selected.label} and
								its model provider. Usage may cost money.
							</p>
							<ControlFields
								key={selected.id}
								control={{
									...selected,
									fields: selected.fields
										.filter((f) => f.key !== "enabled")
										.map((f) =>
											f.depends === "enabled" ? { ...f, depends: "" } : f,
										),
								}}
								edits={edits}
								onChange={change}
								showHeading={false}
							/>
							<p className="field-help">
								Choose the model in Models after startup. Reenter any unsaved
								key if you reopen the draft.
							</p>
						</>
					)}
				</>
			) : (
				<p role="status">
					No compatible provider plugins are installed. Install one in the
					Library and resume this draft, or choose another model source.
				</p>
			)}
		</>
	);
}
