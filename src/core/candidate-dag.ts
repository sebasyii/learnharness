/**
 * The intake's hidden Candidate DAG validator (pedagogy v2, owner
 * 2026-11-27). The model proposes a coarse 10–15 node prerequisite DAG
 * grounded in the curated sources; this pure pass REPAIRS what can be
 * repaired deterministically and REJECTS what needs the model's judgment.
 *
 * Repairs (reported, never silent): duplicate node ids (first wins),
 * dangling / self-loop / duplicate edges, edges that would close a cycle
 * (dropped in input order — the earliest edges stand), unknown source ids,
 * and nodes that cannot reach the goal (pruned).
 *
 * Problems (the model retries): bad slugs, missing titles, a goal that is
 * not a node, a milestone without a contrast case, and a node count
 * outside the bounds after repair.
 */

import type { CandidateDag, CandidateEdge, CandidateNode } from "./contracts/pedagogy.ts";
import { ancestorsOf, closesCycle } from "./dag-utils.ts";

export const CANDIDATE_DAG_MIN_NODES = 10;
export const CANDIDATE_DAG_MAX_NODES = 15;

const SLUG_RE = /^[a-z0-9]+([_-][a-z0-9]+)*$/;

/** The raw shape the tool receives (loosely typed — the model wrote it). */
export interface RawCandidateDag {
	goal: string;
	nodes: Array<{
		id: string;
		title: string;
		summary?: string;
		milestone?: boolean;
		contrastCase?: string;
		sourceIds?: string[];
		propositionIds?: string[];
	}>;
	edges: CandidateEdge[];
}

export type CandidateDagResult =
	| { ok: true; dag: CandidateDag; repairs: string[] }
	| { ok: false; problems: string[] };

export interface CandidateDagOptions {
	minNodes?: number;
	maxNodes?: number;
	/** Known curated source ids; absent = no source-id check. */
	knownSourceIds?: ReadonlySet<string>;
	/** Known graph proposition ids; absent = no proposition-id check. */
	knownPropositionIds?: ReadonlySet<string>;
}

export function validateCandidateDag(raw: RawCandidateDag, opts: CandidateDagOptions = {}): CandidateDagResult {
	const min = opts.minNodes ?? CANDIDATE_DAG_MIN_NODES;
	const max = opts.maxNodes ?? CANDIDATE_DAG_MAX_NODES;
	const problems: string[] = [];
	const repairs: string[] = [];

	// 1. Nodes.
	const nodes: CandidateNode[] = [];
	const seen = new Set<string>();
	for (const n of raw.nodes) {
		if (typeof n.id !== "string" || !SLUG_RE.test(n.id)) {
			problems.push(`Node id ${JSON.stringify(n.id)} is not a lowercase slug (a-z, 0-9, single hyphens/underscores).`);
			continue;
		}
		if (seen.has(n.id)) {
			repairs.push(`Dropped duplicate node "${n.id}" (the first definition stands).`);
			continue;
		}
		if (typeof n.title !== "string" || n.title.trim() === "") {
			problems.push(`Node "${n.id}" needs a non-empty title.`);
			continue;
		}
		seen.add(n.id);
		const milestone = n.milestone === true;
		const contrastCase = typeof n.contrastCase === "string" && n.contrastCase.trim() ? n.contrastCase.trim() : undefined;
		if (milestone && !contrastCase) problems.push(`Milestone "${n.id}" needs a contrastCase (the confusable or wrong model it is defined against).`);
		const filterIds = (ids: string[] | undefined, known: ReadonlySet<string> | undefined, label: string): string[] => {
			const unique = [...new Set((ids ?? []).filter((id) => typeof id === "string" && id.length > 0))];
			if (!known) return unique;
			const kept = unique.filter((id) => known.has(id));
			const dropped = unique.filter((id) => !known.has(id));
			if (dropped.length > 0) repairs.push(`Node "${n.id}": dropped unknown ${label} ${dropped.join(", ")}.`);
			return kept;
		};
		nodes.push({
			id: n.id,
			title: n.title.trim(),
			...(typeof n.summary === "string" && n.summary.trim() ? { summary: n.summary.trim() } : {}),
			milestone,
			...(contrastCase ? { contrastCase } : {}),
			sourceIds: filterIds(n.sourceIds, opts.knownSourceIds, "source ids"),
			propositionIds: filterIds(n.propositionIds, opts.knownPropositionIds, "proposition ids"),
		});
	}
	if (!seen.has(raw.goal)) problems.push(`goal "${raw.goal}" is not one of the nodes.`);
	if (problems.length > 0) return { ok: false, problems };

	// 2. Edges: endpoints, self-loops, duplicates, cycles — earliest stand.
	const edges: CandidateEdge[] = [];
	const edgeKeys = new Set<string>();
	for (const e of raw.edges) {
		const label = `${e.from} → ${e.to}`;
		if (!seen.has(e.from) || !seen.has(e.to)) {
			repairs.push(`Dropped edge ${label}: an endpoint is not a node.`);
			continue;
		}
		if (e.from === e.to) {
			repairs.push(`Dropped self-loop ${label}.`);
			continue;
		}
		const key = `${e.from}\u0000${e.to}`;
		if (edgeKeys.has(key)) {
			repairs.push(`Dropped duplicate edge ${label}.`);
			continue;
		}
		if (closesCycle(edges, e.from, e.to)) {
			repairs.push(`Dropped edge ${label}: it closes a cycle.`);
			continue;
		}
		edgeKeys.add(key);
		edges.push({ from: e.from, to: e.to });
	}

	// 3. Reachability: every node must lead to the goal.
	const feedsGoal = ancestorsOf(edges, raw.goal);
	const unreachable = nodes.filter((n) => n.id !== raw.goal && !feedsGoal.has(n.id)).map((n) => n.id);
	let keptNodes = nodes;
	let keptEdges = edges;
	if (unreachable.length > 0) {
		const drop = new Set(unreachable);
		repairs.push(`Pruned nodes that do not lead to the goal: ${unreachable.join(", ")}.`);
		keptNodes = nodes.filter((n) => !drop.has(n.id));
		keptEdges = edges.filter((e) => !drop.has(e.from) && !drop.has(e.to));
	}

	if (keptNodes.length < min || keptNodes.length > max) {
		return {
			ok: false,
			problems: [
				`The DAG has ${keptNodes.length} nodes leading to the goal after repair; it needs ${min}–${max}.` +
					(repairs.length > 0 ? ` Repairs applied: ${repairs.join(" ")}` : ""),
			],
		};
	}
	return { ok: true, dag: { nodes: keptNodes, edges: keptEdges, goal: raw.goal }, repairs };
}
