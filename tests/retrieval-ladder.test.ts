/**
 * Practice retrieval ladder, calibration, grade mapping and interleaving
 * (pedagogy v2).
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { MasteryEntry } from "../src/core/contracts/pedagogy.ts";
import {
	calibrate,
	masteredBy,
	practiceGrade,
	requiredTier,
	selectInterleaved,
	siblingsOf,
	teachingGrade,
} from "../src/core/retrieval-ladder.ts";

describe("ladder", () => {
	it("defaults to FreeRecall and steps down one tier per failure", () => {
		assert.equal(requiredTier([]), "FreeRecall");
		assert.equal(requiredTier([{ tier: "FreeRecall", outcome: "surrendered" }]), "CuedRecall");
		assert.equal(requiredTier([{ tier: "CuedRecall", outcome: "movedOn" }]), "Recognition");
		assert.equal(requiredTier([{ tier: "Recognition", outcome: "dismissed" }]), "Recognition");
		assert.equal(requiredTier([{ tier: "FreeRecall", outcome: "surrendered" }, { tier: "CuedRecall", outcome: "solvedWithHints" }]), "FreeRecall");
	});

	it("only unassisted FreeRecall is mastery", () => {
		assert.equal(masteredBy("FreeRecall", null, "solved"), true);
		assert.equal(masteredBy("FreeRecall", "R0", "solved"), true);
		assert.equal(masteredBy("FreeRecall", "R1", "solvedWithHints"), false);
		assert.equal(masteredBy("CuedRecall", null, "solved"), false);
	});
});

describe("calibration and grades", () => {
	it("Certain + wrong is a misconception; Guessing + right caps at Hard", () => {
		assert.deepEqual(calibrate("Certain", false), { grade: 1, misconception: true });
		assert.deepEqual(calibrate("Guessing", true), { grade: 2, misconception: false });
		assert.deepEqual(calibrate("Unsure", false), { grade: null, misconception: false });
		assert.deepEqual(calibrate(undefined, false), { grade: null, misconception: false });
	});

	it("maps practice outcomes to grades and credited tiers", () => {
		assert.deepEqual(practiceGrade({ outcome: "solved", rung: null, tier: "FreeRecall" }), { grade: 3, creditedTier: "FreeRecall", misconception: false });
		assert.deepEqual(practiceGrade({ outcome: "solvedWithHints", rung: "R1", tier: "FreeRecall" }), { grade: 3, creditedTier: "CuedRecall", misconception: false });
		assert.deepEqual(practiceGrade({ outcome: "solvedWithHints", rung: "R3", tier: "Recognition" }), { grade: 2, creditedTier: "Recognition", misconception: false });
		assert.deepEqual(practiceGrade({ outcome: "surrendered", rung: "R5", tier: "FreeRecall" }), { grade: 1, creditedTier: null, misconception: false });
	});

	it("applies calibration on top of the outcome", () => {
		assert.deepEqual(practiceGrade({ outcome: "solved", rung: null, tier: "FreeRecall", firstClaimCorrect: false, confidence: "Certain" }), { grade: 1, creditedTier: null, misconception: true });
		assert.equal(practiceGrade({ outcome: "solved", rung: null, tier: "FreeRecall", firstClaimCorrect: true, confidence: "Guessing" }).grade, 2);
		assert.equal(practiceGrade({ outcome: "surrendered", rung: null, tier: "FreeRecall", firstClaimCorrect: true, confidence: "Guessing" }).grade, 1);
	});

	it("maps teaching checks", () => {
		assert.deepEqual(teachingGrade(true, "quiz"), { grade: 3, creditedTier: "Recognition", misconception: false });
		assert.deepEqual(teachingGrade(true, "explain"), { grade: 3, creditedTier: "FreeRecall", misconception: false });
		assert.deepEqual(teachingGrade(false, "explain"), { grade: 1, creditedTier: null, misconception: false });
	});
});

describe("interleaving", () => {
	// [a,b]⟹x, [x,c]⟹y, [a]⟹z
	const chains = [
		{ premises: ["a", "b"], conclusion: "x" },
		{ premises: ["x", "c"], conclusion: "y" },
		{ premises: ["a"], conclusion: "z" },
	];

	it("siblings are co-premises plus conclusions drawn from the node's own premises", () => {
		assert.deepEqual(siblingsOf("a", chains), ["b"]);
		assert.deepEqual(siblingsOf("x", chains), ["c", "z"]);
		assert.deepEqual(siblingsOf("y", chains), []);
	});

	it("selects target + weakest siblings + the most overdue other proposition", () => {
		const now = new Date("2026-02-01T00:00:00Z");
		const reviewed = (stability: number): MasteryEntry => ({ fsrs: { difficulty: 5, stability, retrievability: 1, lastReviewed: "2026-01-01T00:00:00Z", reps: 1, lapses: 0 }, highestRetrievalTier: "FreeRecall", sources: ["Practiced"] });
		const overlay = { version: 1 as const, entries: { c: reviewed(1000), z: reviewed(5), q: reviewed(1), x: reviewed(2) } };
		assert.deepEqual(selectInterleaved("x", chains, overlay, now), { target: "x", siblings: ["z", "c"], overdue: "q" });
		assert.deepEqual(selectInterleaved("x", chains, overlay, now, 1), { target: "x", siblings: ["z"], overdue: "q" });
	});
});
