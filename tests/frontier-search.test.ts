/**
 * Graph binary search (pedagogy v2): node selection, probe kinds,
 * propagation, locking and the SessionBrief.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { CandidateDag, IntakeState } from "../src/core/contracts/pedagogy.ts";
import {
	applyProbeOutcome,
	compileSessionBrief,
	formatSessionBrief,
	frontierLocked,
	initialKnowledge,
	probeKindFor,
	selectProbeNode,
} from "../src/core/frontier-search.ts";

/** A 7-node chain n0 → … → n6; n4 is a milestone. */
function chainDag(n = 7): CandidateDag {
	return {
		goal: `n${n - 1}`,
		nodes: Array.from({ length: n }, (_, i) => ({ id: `n${i}`, title: `T${i}`, milestone: i === 4, ...(i === 4 ? { contrastCase: "c" } : {}), sourceIds: [], propositionIds: i === 0 ? ["n_x"] : [] })),
		edges: Array.from({ length: n - 1 }, (_, i) => ({ from: `n${i}`, to: `n${i + 1}` })),
	};
}

describe("selectProbeNode", () => {
	it("picks the most balanced split — the middle of a chain", () => {
		const dag = chainDag();
		assert.equal(selectProbeNode(dag, initialKnowledge(dag)), "n3");
	});

	it("breaks ties by total, then topological order", () => {
		const dag = chainDag(6); // n2 (2|3) and n3 (3|2) tie on balance and total
		assert.equal(selectProbeNode(dag, initialKnowledge(dag)), "n2");
	});

	it("returns null when nothing is Unknown", () => {
		const dag = chainDag();
		const states = Object.fromEntries(dag.nodes.map((n) => [n.id, "Held" as const]));
		assert.equal(selectProbeNode(dag, states), null);
	});

	it("ignores resolved nodes when counting the split", () => {
		const dag = chainDag();
		let states = applyProbeOutcome(dag, initialKnowledge(dag), "n3", "Pass"); // n0–n2 LikelyHeld
		assert.equal(selectProbeNode(dag, states), "n5");
		states = applyProbeOutcome(dag, states, "n5", "Fail"); // n6 Blocked
		assert.equal(selectProbeNode(dag, states), "n4");
	});
});

describe("probeKindFor", () => {
	const dag = chainDag();
	const states = initialKnowledge(dag);
	it("milestones with a contrast case get SpotTheFlaw", () => assert.equal(probeKindFor(dag, states, "n4"), "SpotTheFlaw"));
	it("foundational nodes get TwoTier", () => assert.equal(probeKindFor(dag, states, "n1"), "TwoTier"));
	it("others get Prediction", () => assert.equal(probeKindFor(dag, states, "n5"), "Prediction"));
});

describe("applyProbeOutcome", () => {
	it("Pass: node Held, Unknown ancestors LikelyHeld", () => {
		const dag = chainDag();
		const s = applyProbeOutcome(dag, initialKnowledge(dag), "n3", "Pass");
		assert.deepEqual([s.n0, s.n1, s.n2, s.n3, s.n4], ["LikelyHeld", "LikelyHeld", "LikelyHeld", "Held", "Unknown"]);
	});

	it("Fail: node Missing, Unknown descendants Blocked; direct evidence is never overwritten", () => {
		const dag = chainDag();
		let s = applyProbeOutcome(dag, initialKnowledge(dag), "n5", "Pass");
		s = applyProbeOutcome(dag, s, "n2", "Fail");
		assert.equal(s.n2, "Missing");
		assert.equal(s.n5, "Held"); // explicit pass survives
		assert.equal(s.n3, "LikelyHeld"); // already inferred — not Unknown, untouched
		assert.equal(s.n6, "Blocked"); // Unknown descendant of the failed node
	});

	it("does not mutate its input", () => {
		const dag = chainDag();
		const before = initialKnowledge(dag);
		applyProbeOutcome(dag, before, "n3", "Fail");
		assert.equal(before.n3, "Unknown");
	});
});

describe("frontierLocked + SessionBrief", () => {
	it("locks when nothing is Unknown or at the probe cap", () => {
		const dag = chainDag();
		const states = initialKnowledge(dag);
		assert.equal(frontierLocked(dag, states, 0), false);
		assert.equal(frontierLocked(dag, states, 6), true);
		let s = applyProbeOutcome(dag, states, "n6", "Pass");
		assert.equal(frontierLocked(dag, s, 1), true);
		s = applyProbeOutcome(dag, states, "n3", "Pass");
		assert.equal(frontierLocked(dag, s, 1), false);
	});

	it("compiles buckets in topological order, with untested nodes and misconceptions", () => {
		const dag = chainDag();
		let states = applyProbeOutcome(dag, initialKnowledge(dag), "n3", "Pass");
		states = applyProbeOutcome(dag, states, "n5", "Fail");
		const intake: IntakeState = {
			goal: "Understand T6",
			masteryBar: "Applied",
			transferAnchors: [{ domain: "cooking" }],
			dag,
			states,
			probes: [
				{ nodeId: "n3", kind: "TwoTier", outcome: "Pass", at: "t" },
				{ nodeId: "n5", kind: "Prediction", outcome: "Fail", misconception: "thinks X causes Y", at: "t" },
			],
		};
		const brief = compileSessionBrief(intake, ["s1"]);
		assert.deepEqual(brief.held.map((n) => n.id), ["n3"]);
		assert.deepEqual(brief.likelyHeld.map((n) => n.id), ["n0", "n1", "n2"]);
		assert.deepEqual(brief.missing.map((n) => n.id), ["n5"]);
		assert.deepEqual(brief.blocked.map((n) => n.id), ["n6"]);
		assert.deepEqual(brief.untested.map((n) => n.id), ["n4"]);
		assert.deepEqual(brief.misconceptions, [{ nodeId: "n5", text: "thinks X causes Y" }]);
		assert.deepEqual(brief.warmup, []);
		assert.deepEqual(brief.fromMasteryRecord, []);
		assert.deepEqual(brief.likelyHeld[0]!.propositionIds, ["n_x"]);
		const text = formatSessionBrief(brief);
		assert.match(text, /^\[Session brief\]/);
		assert.match(text, /Mastery bar: Applied/);
		assert.match(text, /Untested[\s\S]*n4: T4/);
	});
});
