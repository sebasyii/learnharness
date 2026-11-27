/**
 * Candidate DAG validator (pedagogy v2): deterministic repairs vs. the
 * problems the model must fix itself.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { validateCandidateDag, type RawCandidateDag } from "../src/core/candidate-dag.ts";
import { ancestorsOf, closesCycle, descendantsOf, topologicalOrder } from "../src/core/dag-utils.ts";

/** A 10-node chain a0 → … → a9 (goal a9), milestone a5 with a contrast case. */
function chain(n = 10): RawCandidateDag {
	const nodes = Array.from({ length: n }, (_, i) => ({ id: `a${i}`, title: `Node ${i}`, ...(i === 5 ? { milestone: true, contrastCase: "the wrong model" } : {}) }));
	const edges = Array.from({ length: n - 1 }, (_, i) => ({ from: `a${i}`, to: `a${i + 1}` }));
	return { goal: `a${n - 1}`, nodes, edges };
}

describe("dag-utils", () => {
	const edges = [{ from: "a", to: "b" }, { from: "b", to: "c" }, { from: "a", to: "d" }];
	it("walks ancestors and descendants transitively", () => {
		assert.deepEqual([...ancestorsOf(edges, "c")].sort(), ["a", "b"]);
		assert.deepEqual([...descendantsOf(edges, "a")].sort(), ["b", "c", "d"]);
	});
	it("detects cycle-closing edges and self-loops", () => {
		assert.equal(closesCycle(edges, "c", "a"), true);
		assert.equal(closesCycle(edges, "a", "a"), true);
		assert.equal(closesCycle(edges, "d", "c"), false);
	});
	it("orders topologically with input-order tie breaks", () => {
		assert.deepEqual(topologicalOrder(["d", "c", "b", "a"], edges), ["a", "d", "b", "c"]);
	});
});

describe("validateCandidateDag", () => {
	it("accepts a valid DAG untouched", () => {
		const result = validateCandidateDag(chain());
		assert.equal(result.ok, true);
		if (!result.ok) return;
		assert.deepEqual(result.repairs, []);
		assert.equal(result.dag.nodes.length, 10);
		assert.equal(result.dag.nodes[5]!.milestone, true);
		assert.deepEqual(result.dag.nodes[0]!.sourceIds, []);
	});

	it("repairs cycles by dropping the closing edge (earliest edges stand)", () => {
		const raw = chain();
		raw.edges.push({ from: "a9", to: "a0" });
		const result = validateCandidateDag(raw);
		assert.equal(result.ok, true);
		if (!result.ok) return;
		assert.ok(!result.dag.edges.some((e) => e.from === "a9" && e.to === "a0"));
		assert.match(result.repairs.join(" "), /closes a cycle/);
	});

	it("drops dangling, self-loop and duplicate edges and duplicate nodes", () => {
		const raw = chain();
		raw.edges.push({ from: "a0", to: "ghost" }, { from: "a1", to: "a1" }, { from: "a0", to: "a1" });
		raw.nodes.push({ id: "a3", title: "dup" });
		const result = validateCandidateDag(raw);
		assert.equal(result.ok, true);
		if (!result.ok) return;
		assert.equal(result.repairs.length, 4);
		assert.equal(result.dag.nodes.find((n) => n.id === "a3")!.title, "Node 3");
	});

	it("prunes nodes that cannot reach the goal", () => {
		const raw = chain(11);
		raw.nodes.push({ id: "island", title: "Island" });
		const result = validateCandidateDag(raw);
		assert.equal(result.ok, true);
		if (!result.ok) return;
		assert.ok(!result.dag.nodes.some((n) => n.id === "island"));
		assert.match(result.repairs.join(" "), /island/);
	});

	it("rejects when pruning leaves too few nodes", () => {
		const raw = chain(10);
		raw.edges = raw.edges.filter((e) => e.to !== "a9"); // nothing leads to the goal
		const result = validateCandidateDag(raw);
		assert.equal(result.ok, false);
		if (result.ok) return;
		assert.match(result.problems[0]!, /needs 10–15/);
	});

	it("rejects oversize DAGs, bad slugs, missing goals and contrast-less milestones", () => {
		assert.equal(validateCandidateDag(chain(16)).ok, false);
		const bad = chain();
		bad.nodes[0]!.id = "Bad Slug";
		bad.goal = "nowhere";
		bad.nodes[2] = { ...bad.nodes[2]!, milestone: true };
		const result = validateCandidateDag(bad);
		assert.equal(result.ok, false);
		if (result.ok) return;
		assert.equal(result.problems.length, 3);
	});

	it("filters unknown source and proposition ids against the known sets", () => {
		const raw = chain();
		raw.nodes[0] = { ...raw.nodes[0]!, sourceIds: ["s1", "s9"], propositionIds: ["n_a", "n_zz"] };
		const result = validateCandidateDag(raw, { knownSourceIds: new Set(["s1"]), knownPropositionIds: new Set(["n_a"]) });
		assert.equal(result.ok, true);
		if (!result.ok) return;
		assert.deepEqual(result.dag.nodes[0]!.sourceIds, ["s1"]);
		assert.deepEqual(result.dag.nodes[0]!.propositionIds, ["n_a"]);
		assert.equal(result.repairs.length, 2);
	});
});
