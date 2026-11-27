/**
 * Graph binary search over the intake's Candidate DAG (pedagogy v2,
 * owner 2026-11-27). Pure and deterministic.
 *
 * - selectProbeNode: among Unknown nodes, the one whose outcome resolves
 *   the most in the worst case — maximise min(unknown ancestors, unknown
 *   descendants) (Pass resolves the ancestors, Fail the descendants); ties
 *   go to the larger total, then topological order, then id.
 * - probeKindFor: by node role — a milestone with a contrast case gets
 *   SpotTheFlaw; a foundational node (more unknown descendants than
 *   ancestors) gets TwoTier; anything else gets Prediction.
 * - applyProbeOutcome: Pass → Held, Unknown ancestors → LikelyHeld;
 *   Fail → Missing, Unknown descendants → Blocked. Propagation only ever
 *   rewrites Unknown nodes: direct evidence is never overwritten by
 *   inference.
 * - frontierLocked: no Unknown left, or the probe cap reached.
 */

import {
	MAX_INTAKE_PROBES,
	type BriefNode,
	type CandidateDag,
	type IntakeState,
	type NodeKnowledge,
	type ProbeKind,
	type ProbeOutcome,
	type SessionBrief,
} from "./contracts/pedagogy.ts";
import { ancestorsOf, descendantsOf, topologicalOrder } from "./dag-utils.ts";

export type KnowledgeStates = Readonly<Record<string, NodeKnowledge>>;

/** Every node Unknown — the intake's starting point. */
export function initialKnowledge(dag: CandidateDag): Record<string, NodeKnowledge> {
	return Object.fromEntries(dag.nodes.map((n) => [n.id, "Unknown" as NodeKnowledge]));
}

function stateOf(states: KnowledgeStates, id: string): NodeKnowledge {
	return states[id] ?? "Unknown";
}

/** Unknown-ancestor / unknown-descendant counts for one node. */
export function unknownSplit(dag: CandidateDag, states: KnowledgeStates, id: string): { ancestors: number; descendants: number } {
	const count = (ids: Set<string>) => [...ids].filter((x) => stateOf(states, x) === "Unknown").length;
	return { ancestors: count(ancestorsOf(dag.edges, id)), descendants: count(descendantsOf(dag.edges, id)) };
}

/** The next node to probe, or null when nothing is Unknown. */
export function selectProbeNode(dag: CandidateDag, states: KnowledgeStates): string | null {
	const order = topologicalOrder(dag.nodes.map((n) => n.id), dag.edges);
	const rank = new Map(order.map((id, i) => [id, i]));
	let best: { id: string; balance: number; total: number; rank: number } | null = null;
	for (const id of order) {
		if (stateOf(states, id) !== "Unknown") continue;
		const { ancestors, descendants } = unknownSplit(dag, states, id);
		const candidate = { id, balance: Math.min(ancestors, descendants), total: ancestors + descendants, rank: rank.get(id)! };
		if (
			best === null ||
			candidate.balance > best.balance ||
			(candidate.balance === best.balance && candidate.total > best.total) ||
			(candidate.balance === best.balance && candidate.total === best.total && candidate.rank < best.rank) ||
			(candidate.balance === best.balance && candidate.total === best.total && candidate.rank === best.rank && id < best.id)
		) best = candidate;
	}
	return best?.id ?? null;
}

/** The probe kind the server fixes for a node (owner rule, 2026-11-27). */
export function probeKindFor(dag: CandidateDag, states: KnowledgeStates, id: string): ProbeKind {
	const node = dag.nodes.find((n) => n.id === id);
	if (node?.milestone && node.contrastCase) return "SpotTheFlaw";
	const { ancestors, descendants } = unknownSplit(dag, states, id);
	return descendants > ancestors ? "TwoTier" : "Prediction";
}

/** Record one probe outcome and propagate it. Returns a new state map. */
export function applyProbeOutcome(dag: CandidateDag, states: KnowledgeStates, id: string, outcome: ProbeOutcome): Record<string, NodeKnowledge> {
	const next: Record<string, NodeKnowledge> = { ...states };
	if (outcome === "Pass") {
		next[id] = "Held";
		for (const a of ancestorsOf(dag.edges, id)) if (stateOf(next, a) === "Unknown") next[a] = "LikelyHeld";
	} else {
		next[id] = "Missing";
		for (const d of descendantsOf(dag.edges, id)) if (stateOf(next, d) === "Unknown") next[d] = "Blocked";
	}
	return next;
}

/** The knowledge frontier is locked: nothing Unknown, or the cap is hit. */
export function frontierLocked(dag: CandidateDag, states: KnowledgeStates, probes: number, maxProbes = MAX_INTAKE_PROBES): boolean {
	if (probes >= maxProbes) return true;
	return dag.nodes.every((n) => stateOf(states, n.id) !== "Unknown");
}

/** Compile the compact handoff the teacher starts from. */
export function compileSessionBrief(intake: IntakeState, sourceIds: readonly string[] = []): SessionBrief {
	const dag = intake.dag;
	if (!dag) throw new Error("compileSessionBrief: the intake has no candidate DAG");
	const order = topologicalOrder(dag.nodes.map((n) => n.id), dag.edges);
	const byId = new Map(dag.nodes.map((n) => [n.id, n]));
	const bucket = (k: NodeKnowledge): BriefNode[] =>
		order
			.filter((id) => stateOf(intake.states, id) === k)
			.map((id) => {
				const n = byId.get(id)!;
				return { id, title: n.title, propositionIds: [...n.propositionIds] };
			});
	return {
		goal: intake.goal ?? byId.get(dag.goal)?.title ?? dag.goal,
		goalNodeId: dag.goal,
		masteryBar: intake.masteryBar ?? null,
		transferAnchors: intake.transferAnchors.map((a) => ({ ...a })),
		held: bucket("Held"),
		likelyHeld: bucket("LikelyHeld"),
		missing: bucket("Missing"),
		blocked: bucket("Blocked"),
		untested: bucket("Unknown"),
		fromMasteryRecord: [...(intake.overlayHeld ?? [])],
		warmup: order.filter((id) => intake.warmups?.includes(id)).map((id) => {
			const n = byId.get(id)!;
			return { id, title: n.title, propositionIds: [...n.propositionIds] };
		}),
		misconceptions: intake.probes.filter((p) => p.misconception).map((p) => ({ nodeId: p.nodeId, text: p.misconception! })),
		probes: intake.probes.length,
		sourceIds: [...sourceIds],
	};
}

/** The SessionBrief as the teacher reads it (the context cut's content). */
export function formatSessionBrief(brief: SessionBrief): string {
	const list = (nodes: BriefNode[]) => (nodes.length === 0 ? "  (none)" : nodes.map((n) => `  - ${n.id}: ${n.title}${n.propositionIds.length ? ` [${n.propositionIds.join(", ")}]` : ""}`).join("\n"));
	const lines = [
		"[Session brief] — the intake's result. The probing transcript is not in your context; this brief is the whole handoff.",
		"",
		`Goal: ${brief.goal} (goal node: ${brief.goalNodeId})`,
		`Mastery bar: ${brief.masteryBar ?? "not stated"}`,
		`Transfer anchors: ${brief.transferAnchors.length ? brief.transferAnchors.map((a) => (a.note ? `${a.domain} (${a.note})` : a.domain)).join("; ") : "none"}`,
		`Probes run: ${brief.probes}`,
		"",
		"Held (demonstrated, or pruned by the mastery record):",
		list(brief.held),
		...(brief.fromMasteryRecord.length ? [`  (from the mastery record: ${brief.fromMasteryRecord.join(", ")})`] : []),
		"Likely held (inferred from a passed dependent):",
		list(brief.likelyHeld),
		"Missing (failed a probe):",
		list(brief.missing),
		"Blocked (depends on something missing):",
		list(brief.blocked),
		"Untested (check before building on these):",
		list(brief.untested),
		"Warm-up (one free-recall check each, no re-teaching):",
		list(brief.warmup),
		"",
		"Misconceptions observed:",
		brief.misconceptions.length ? brief.misconceptions.map((m) => `  - ${m.nodeId}: ${m.text}`).join("\n") : "  (none)",
		"",
		`Curated sources: ${brief.sourceIds.length ? brief.sourceIds.join(", ") : "none (uncited claims must be marked [unverified])"}`,
	];
	return lines.join("\n");
}
