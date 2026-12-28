import { ChevronDown } from "lucide-react";
import { CollectionTable } from "./CollectionTable";
import type { GuidedRow, SavedSetup, Simple } from "./guided";

export function GuidedSummary({
	rows,
	change,
	disabled,
	model,
}: {
	rows: GuidedRow[];
	change?: (row: GuidedRow) => void;
	disabled: boolean;
	model: boolean;
}) {
	return (
		<dl className="guided-summary">
			{rows.map((row) => (
				<div key={row.label + row.value}>
					<dt>{row.label}</dt>
					<dd>
						{row.value}
						{row.step === "model" && model && (
							<span>Other models on this server may be accessible.</span>
						)}
					</dd>
					{change && row.step && (
						<dd>
							<button
								type="button"
								className="text-button"
								aria-label={`Change ${row.label}`}
								disabled={disabled}
								onClick={() => change(row)}
							>
								Change
							</button>
						</dd>
					)}
				</div>
			))}
		</dl>
	);
}

export function SavedSetups({
	simple,
	agents,
	select,
}: {
	simple: Simple;
	agents: [string, string][];
	select: (s: SavedSetup) => void;
}) {
	return (
		<details className="form-section expand-group creation-disclosure">
			<summary>
				<ChevronDown size={18} />
				Use saved setup…
			</summary>
			<div className="accordion-body">
				<p>
					Reuse the agent, suggested ports, website list and approvals. Choose a
					fresh workspace and confirm your model. Credentials, search, extra
					folders and other grants stay behind.
				</p>
				<CollectionTable
					label="saved setups"
					columnLabels={{
						name: "Sandbox",
						description: "Agent and ports",
						version: "Website list",
					}}
					searchHint="Sandbox or agent…"
					rows={simple.saved.map((row) => {
						const agent =
							agents.find(([id]) => id === row.agent)?.[1] || row.agent;
						const access =
							simple.presets.find((p) => p.id === row.preset)?.label ||
							row.preset;
						return {
							id: row.name,
							name: row.name,
							description: [agent, row.ports].filter(Boolean).join(" · "),
							version: access,
							details: [
								["Agent", agent],
								["Local model ports", row.ports || "None"],
								["Website list", access],
								["Approvals", row.approval],
							],
							actions: (
								<button
									type="button"
									aria-label={`Use setup from ${row.name}`}
									onClick={() => select(row)}
								>
									Use setup
								</button>
							),
						};
					})}
				/>
			</div>
		</details>
	);
}
