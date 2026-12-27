import { expect, it } from "vitest";
import {
	canGuide,
	chosenModel,
	modelIssue,
	refreshModels,
	searchRevision,
	workspaceChange,
} from "./guided";
import type { Control } from "./types";

it("suggests workspace and name without replacing an explicit choice", () => {
	const edit = (field: string, value: string, manual: string[] = []) =>
		workspaceChange(
			{ mkdir: true },
			"/projects",
			field,
			value,
			new Set(manual),
		);
	expect(edit("name", "atlas").workspace).toBe("/projects/atlas");
	expect(edit("workspace", "/work/New project/").name).toBe("new-project");
	expect(edit("workspace", "/work/New project", ["name"])).toEqual({
		workspace: "/work/New project",
	});
	expect(edit("name", "atlas", ["workspace"])).toEqual({ name: "atlas" });
});

const control = (id: string): Control => ({
	id,
	category: "models",
	label: id,
	fields: [],
});

it("keeps unavailable results but restores the grant only on a fresh match of both port and ID", () => {
	const selected = {
		primary_agent: "hermes",
		saved_ports: "8000,8001",
		...chosenModel(8000, "atlas"),
	};
	const atlas = { id: "atlas", name: "Atlas", port: 8000 };
	const initial = { models: [atlas], errors: [] };
	const moved = { ...atlas, port: 8001 };
	const failure = { port: 8000, message: "Offline", needs_key: false };
	for (const scan of [null, { models: [moved], errors: [failure] }]) {
		const { result, grant } = refreshModels(initial, scan, selected);
		expect(grant).toBe("");
		expect(result.models).toContainEqual({ ...atlas, stale: true });
		const pending = { ...selected, local_model_ports: grant };
		expect(modelIssue(pending, [], {})).toMatch(/Find models/);
		expect(
			refreshModels(result, { models: [moved], errors: [] }, pending).grant,
		).toBe("");
		expect(refreshModels(result, initial, pending)).toEqual({
			result: initial,
			grant: "8000",
		});
	}
});

it("keeps the discovery list out of the granted ports and checks the selected port", () => {
	const pick = {
		primary_agent: "pi",
		saved_ports: "8000,8001",
		...chosenModel(8001, "chat"),
	};
	expect(pick.local_model_ports).toBe("8001");
	expect(modelIssue(pick, [], {})).toBe("");
	expect(modelIssue({ ...pick, local_model_ports: "8000" }, [], {})).toMatch(
		/Find models/,
	);
	const key = control("local-key:8001");
	const pending = { ...pick, ...chosenModel(8001, "") };
	expect(
		modelIssue(pending, [key], { [key.id]: { credential: "enter" } }),
	).toMatch(/API key/);
	expect(
		modelIssue(pending, [key], { [key.id]: { credential: "saved" } }),
	).toBe("");
});

it("requires a compatible model connection for the selected agent", () => {
	const values = { primary_agent: "hermes", simple_source: "plugin" };
	const plugin = control("model-provider:example");
	const edits = { [plugin.id]: { enabled: true } };
	expect(modelIssue(values, [plugin], edits)).toBe("");
	expect(modelIssue(values, [{ ...plugin, compatible: false }], edits)).toMatch(
		/incompatible/,
	);
	expect(
		modelIssue({ ...values, simple_source: "hosted" }, [plugin], edits),
	).toMatch(/incompatible/);
});

it("keeps custom destination rules and multiple model connections in Expert", () => {
	const controls = [control("destinations")];
	const simple = {
		controls,
		values: {},
		saved: [],
		workspace_root: "/projects",
		presets: [{ id: "model", label: "Model only", groups: [] }],
	};
	const destinations = { website_groups: [] };
	expect(canGuide({}, simple, controls, { destinations })).toBe("");
	expect(
		canGuide({ network: "unrestricted" }, simple, controls, {
			destinations: { ...destinations, allowlist: "example.org:443" },
		}),
	).toMatch(/destinations/);
	expect(
		canGuide({ local_model_ports: "8000,8001" }, simple, controls, {
			destinations,
		}),
	).toMatch(/multiple/);
});

it("carries only the simple search toggle across agents with different search forms", () => {
	const search = { enabled: true, settings_revision: "one" };
	const controls = [{ ...control("web-search"), settings_revision: "two" }];
	expect(
		searchRevision(controls, { "web-search": search })["web-search"],
	).toEqual({ enabled: true, settings_revision: "two" });
	const expert = { "web-search": { ...search, search_mode: "auto" } };
	expect(searchRevision(controls, expert)).toBe(expert);
});
