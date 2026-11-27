/**
 * DetourStack (pedagogy v2): teaching prerequisite detours and practice
 * self-explanation repairs.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { PrerequisiteDetour } from "../src/core/contracts/pedagogy.ts";
import {
	DetourError,
	detourNodeLock,
	popPrerequisite,
	pushPrerequisite,
	pushSelfExplanation,
	repairTarget,
	resolveSelfExplanation,
	topDetour,
} from "../src/core/detour-stack.ts";

const frame = (resume: string, node: string): PrerequisiteDetour => ({ kind: "prerequisite", resume, node, pushedBy: `call_${node}`, pushedAt: "t" });

describe("prerequisite detours", () => {
	it("push locks teaching to X; a verified pop returns B", () => {
		const stack = pushPrerequisite(undefined, frame("b", "x"));
		assert.equal(detourNodeLock(stack), "x");
		assert.throws(() => popPrerequisite(stack, false), DetourError);
		const popped = popPrerequisite(stack, true);
		assert.deepEqual(popped.stack, []);
		assert.equal(popped.frame.resume, "b");
		assert.equal(detourNodeLock(popped.stack), null);
	});

	it("nests only from the locked node, LIFO", () => {
		let stack = pushPrerequisite(undefined, frame("b", "x"));
		assert.throws(() => pushPrerequisite(stack, frame("b", "y")), /must pause "x"/);
		stack = pushPrerequisite(stack, frame("x", "y"));
		assert.equal(detourNodeLock(stack), "y");
		const first = popPrerequisite(stack, true);
		assert.equal(first.frame.resume, "x");
		assert.equal(detourNodeLock(first.stack), "x");
	});

	it("refuses self-detours, repeats and popping an empty stack", () => {
		assert.throws(() => pushPrerequisite(undefined, frame("b", "b")), DetourError);
		const stack = pushPrerequisite(undefined, frame("b", "x"));
		assert.throws(() => pushPrerequisite(stack, frame("x", "b")), /already on the detour stack/);
		assert.throws(() => popPrerequisite([], true), /No teaching detour/);
		assert.equal(topDetour(undefined), null);
	});
});

describe("self-explanation repairs", () => {
	it("push once per target, resolve by target", () => {
		const f = { kind: "self-explanation" as const, target: "n_a", pushedBy: "c1", pushedAt: "t" };
		let stack = pushSelfExplanation(undefined, f);
		stack = pushSelfExplanation(stack, { ...f, pushedBy: "c2" });
		assert.equal(stack.length, 1);
		assert.equal(repairTarget(stack), "n_a");
		assert.equal(detourNodeLock(stack), null);
		assert.deepEqual(resolveSelfExplanation(stack, "n_b"), stack);
		assert.deepEqual(resolveSelfExplanation(stack, "n_a"), []);
	});
});

describe("plan frontier view", async () => {
	const { frontierRows, activeDetourBanner } = await import("../src/core/plan-frontier.ts");
	const tree = { nodes: [{ id: "g", title: "Goal" }, { id: "a", title: "A" }, { id: "x", title: "X" }], edges: [{ from: "a", to: "g" }, { from: "x", to: "g" }], version: 1 };
	it("orders nodes by dependency and lets frontier marks win over the intake", () => {
		const rows = frontierRows(tree, { v2: true, nodeMarks: { a: "Skipped" }, intake: { transferAnchors: [], probes: [], states: { a: "Held", g: "Missing" }, dag: { goal: "g", edges: [], nodes: [{ id: "g", title: "Goal", milestone: true, contrastCase: "c", sourceIds: [], propositionIds: [] }] } } });
		assert.deepEqual(rows.map((r) => [r.id, r.state, r.milestone]), [["a", "Skipped", false], ["x", null, false], ["g", "Missing", true]]);
	});
	it("describes the active teaching detour", () => {
		assert.equal(activeDetourBanner(tree, { v2: true }), null);
		assert.match(activeDetourBanner(tree, { v2: true, detours: [frame("g", "x")] })!.text, /building “X” before returning to “Goal”/);
	});
});
