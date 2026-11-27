/**
 * The plan popup's frontier view (pedagogy v2, owner 2026-11-27): what the
 * session knows about each plan node, and the active detour. Pure,
 * browser-safe — the popup renders it, the record supplies the inputs.
 */

import type { NodeKnowledge, PedagogyState } from "./contracts/pedagogy.ts";
import type { PlanTree } from "./contracts/plan.ts";
import { topDetour } from "./detour-stack.ts";
import { topologicalOrder } from "./dag-utils.ts";

export type FrontierState = NodeKnowledge | "Skipped";

export interface FrontierRow {
	id: string;
	title: string;
	/** null = no evidence (a plan node the intake never saw). */
	state: FrontierState | null;
	milestone: boolean;
}

/** Plan nodes in dependency order with their knowledge state: a frontier
 *  mark (Already Know → Held, Skip → Skipped) wins over the intake. */
export function frontierRows(tree: PlanTree, pedagogy: PedagogyState | undefined): FrontierRow[] {
	const byId = new Map(tree.nodes.map((n) => [n.id, n]));
	const milestones = new Set(pedagogy?.plan?.milestones ?? pedagogy?.intake?.dag?.nodes.filter((n) => n.milestone).map((n) => n.id) ?? []);
	return topologicalOrder(tree.nodes.map((n) => n.id), tree.edges).map((id) => {
		const mark = pedagogy?.nodeMarks?.[id];
		const state: FrontierState | null = mark ?? pedagogy?.intake?.states[id] ?? null;
		return { id, title: byId.get(id)!.title, state, milestone: milestones.has(id) };
	});
}

/** The active teaching detour, for the banner (null = none). */
export function activeDetourBanner(tree: PlanTree | null, pedagogy: PedagogyState | undefined): { node: string; resume: string; text: string } | null {
	const top = topDetour(pedagogy?.detours);
	if (top?.kind !== "prerequisite") return null;
	const title = (id: string) => tree?.nodes.find((n) => n.id === id)?.title ?? id;
	return { node: top.node, resume: top.resume, text: `Detour: building “${title(top.node)}” before returning to “${title(top.resume)}”.` };
}
