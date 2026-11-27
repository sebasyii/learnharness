/**
 * Small, pure DAG helpers over `{from, to}` edge lists (`from` is a
 * prerequisite of `to`). Shared by the candidate-DAG validator and the
 * frontier search. Deterministic: every traversal visits in sorted order.
 */

export interface DagEdge {
	from: string;
	to: string;
}

function adjacency(edges: readonly DagEdge[], reverse: boolean): Map<string, string[]> {
	const map = new Map<string, string[]>();
	for (const e of edges) {
		const [a, b] = reverse ? [e.to, e.from] : [e.from, e.to];
		const list = map.get(a);
		if (list) list.push(b);
		else map.set(a, [b]);
	}
	return map;
}

function walk(start: string, next: Map<string, string[]>): Set<string> {
	const out = new Set<string>();
	const stack = [...(next.get(start) ?? [])];
	while (stack.length > 0) {
		const id = stack.pop()!;
		if (out.has(id) || id === start) continue;
		out.add(id);
		for (const n of next.get(id) ?? []) stack.push(n);
	}
	return out;
}

/** Every node that must be understood before `id` (transitively). */
export function ancestorsOf(edges: readonly DagEdge[], id: string): Set<string> {
	return walk(id, adjacency(edges, true));
}

/** Every node that depends on `id` (transitively). */
export function descendantsOf(edges: readonly DagEdge[], id: string): Set<string> {
	return walk(id, adjacency(edges, false));
}

/** Would adding from→to close a cycle over `edges`? */
export function closesCycle(edges: readonly DagEdge[], from: string, to: string): boolean {
	if (from === to) return true;
	return descendantsOf(edges, to).has(from);
}

/** Kahn's topological order; ties broken by the given node order. Nodes on
 *  a cycle (never produced by the validator) are appended in input order. */
export function topologicalOrder(nodeIds: readonly string[], edges: readonly DagEdge[]): string[] {
	const position = new Map(nodeIds.map((id, i) => [id, i]));
	const indegree = new Map(nodeIds.map((id) => [id, 0]));
	for (const e of edges) if (indegree.has(e.to) && indegree.has(e.from)) indegree.set(e.to, indegree.get(e.to)! + 1);
	const next = adjacency(edges, false);
	const ready = nodeIds.filter((id) => indegree.get(id) === 0);
	const order: string[] = [];
	while (ready.length > 0) {
		ready.sort((a, b) => position.get(a)! - position.get(b)!);
		const id = ready.shift()!;
		order.push(id);
		for (const n of next.get(id) ?? []) {
			if (!indegree.has(n)) continue;
			const d = indegree.get(n)! - 1;
			indegree.set(n, d);
			if (d === 0) ready.push(n);
		}
	}
	for (const id of nodeIds) if (!order.includes(id)) order.push(id);
	return order;
}
