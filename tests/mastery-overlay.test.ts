/**
 * Mastery overlay (pedagogy v2): event application and the planning
 * thresholds (prune / warm-up / include).
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { MasteryEntry } from "../src/core/contracts/pedagogy.ts";
import {
	applyToOverlay,
	emptyOverlay,
	maxTier,
	overdueIds,
	planningAction,
	planningActionForNode,
	recordImported,
	recordReview,
} from "../src/core/mastery-overlay.ts";

const DAY = 24 * 60 * 60 * 1000;
const T0 = new Date("2026-01-01T00:00:00Z");
const after = (days: number) => new Date(T0.getTime() + days * DAY);

/** An entry whose stability is S days, reviewed at T0. */
function entry(stability: number, tier: MasteryEntry["highestRetrievalTier"], sources: MasteryEntry["sources"] = ["Practiced"]): MasteryEntry {
	return { fsrs: { difficulty: 5, stability, retrievability: 1, lastReviewed: T0.toISOString(), reps: 1, lapses: 0 }, highestRetrievalTier: tier, sources };
}

describe("recordReview", () => {
	it("creates an entry, keeps the strongest tier and unions sources", () => {
		let e = recordReview(undefined, { grade: 3, creditedTier: "FreeRecall", source: "Practiced", at: T0 });
		e = recordReview(e, { grade: 3, creditedTier: "Recognition", source: "Taught", at: after(1) });
		assert.equal(e.highestRetrievalTier, "FreeRecall");
		assert.deepEqual(e.sources, ["Taught", "Practiced"]);
		assert.equal(e.fsrs!.reps, 2);
	});

	it("a misconception records Again, resets stability and flags the entry", () => {
		const base = recordReview(undefined, { grade: 3, creditedTier: "FreeRecall", source: "Practiced", at: T0 });
		const e = recordReview(base, { grade: 1, creditedTier: null, source: "Practiced", at: after(2), misconception: { note: "sign error model" } });
		assert.equal(e.fsrs!.stability, 0.4872);
		assert.equal(e.fsrs!.lapses, 1);
		assert.deepEqual(e.misconception, { at: after(2).toISOString(), note: "sign error model" });
	});

	it("Imported only fills an absent entry", () => {
		assert.deepEqual(recordImported(undefined), { fsrs: null, highestRetrievalTier: null, sources: ["Imported"] });
		const existing = entry(10, "CuedRecall");
		assert.equal(recordImported(existing), existing);
		const overlay = applyToOverlay(emptyOverlay(), [{ id: "n_a", imported: true }]);
		assert.deepEqual(overlay.entries.n_a!.sources, ["Imported"]);
	});

	it("maxTier orders Recognition < CuedRecall < FreeRecall", () => {
		assert.equal(maxTier("CuedRecall", "Recognition"), "CuedRecall");
		assert.equal(maxTier(null, "Recognition"), "Recognition");
		assert.equal(maxTier(null, null), null);
	});
});

describe("planningAction", () => {
	it("prunes R ≥ 0.85 verified by FreeRecall", () => assert.equal(planningAction(entry(100, "FreeRecall"), after(1)), "prune"));
	it("warms up R ≥ 0.85 without FreeRecall verification", () => assert.equal(planningAction(entry(100, "CuedRecall"), after(1)), "warmup"));
	it("warms up 0.60 ≤ R < 0.85", () => assert.equal(planningAction(entry(10, "FreeRecall"), after(24)), "warmup")); // R(24d, S=10) ≈ 0.80
	it("includes R < 0.60", () => assert.equal(planningAction(entry(1, "FreeRecall"), after(30)), "include"));
	it("includes Imported-only and absent entries", () => {
		assert.equal(planningAction({ ...entry(100, "FreeRecall"), sources: ["Imported"] }, after(1)), "include");
		assert.equal(planningAction(recordImported(undefined), after(1)), "include");
		assert.equal(planningAction(undefined, after(1)), "include");
	});

	it("a node takes its weakest linked proposition; unlinked nodes are included", () => {
		const overlay = { version: 1 as const, entries: { a: entry(100, "FreeRecall"), b: entry(10, "FreeRecall") } };
		assert.equal(planningActionForNode(["a"], overlay, after(1)), "prune");
		assert.equal(planningActionForNode(["a", "b"], overlay, after(24)), "warmup");
		assert.equal(planningActionForNode(["a", "missing"], overlay, after(1)), "include");
		assert.equal(planningActionForNode([], overlay, after(1)), "include");
	});

	it("lists overdue propositions most-forgotten first", () => {
		const overlay = { version: 1 as const, entries: { a: entry(100, "FreeRecall"), b: entry(10, "FreeRecall"), c: entry(1, "FreeRecall"), d: recordImported(undefined) } };
		assert.deepEqual(overdueIds(overlay, after(24)), ["c", "b"]);
	});
});
