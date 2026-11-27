/**
 * FSRS-4.5 math (pedagogy v2) against reference values computed
 * independently from the published formulas and default weights
 * (open-spaced-repetition/awesome-fsrs wiki, "The Algorithm").
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	FSRS45_WEIGHTS,
	forgettingCurve,
	initialDifficulty,
	initialStability,
	nextIntervalDays,
	resetStability,
	retrievabilityAt,
	review,
} from "../src/core/fsrs.ts";

const DAY = 24 * 60 * 60 * 1000;
const T0 = new Date("2026-01-01T00:00:00Z");
const close = (actual: number, expected: number, eps = 1e-6) => assert.ok(Math.abs(actual - expected) < eps, `${actual} ≉ ${expected}`);

describe("FSRS-4.5", () => {
	it("pins the 17 published default weights", () => {
		assert.equal(FSRS45_WEIGHTS.length, 17);
		assert.deepEqual(FSRS45_WEIGHTS.slice(0, 4), [0.4872, 1.4003, 3.7145, 13.8206]);
	});

	it("forgetting curve: R(S, S) = 0.9, R(0, S) = 1, monotone decreasing", () => {
		close(forgettingCurve(10, 10), 0.9);
		close(forgettingCurve(0, 10), 1);
		assert.ok(forgettingCurve(20, 10) < forgettingCurve(10, 10));
		close(nextIntervalDays(7.5, 0.9), 7.5);
	});

	it("initial stability and difficulty per grade", () => {
		assert.deepEqual([1, 2, 3, 4].map((g) => initialStability(g as 1 | 2 | 3 | 4)), [0.4872, 1.4003, 3.7145, 13.8206]);
		close(initialDifficulty(1), 7.6214);
		close(initialDifficulty(3), 5.1618);
		close(initialDifficulty(4), 3.932);
	});

	it("first review seeds the state", () => {
		const s = review(null, 3, T0);
		assert.deepEqual(s, { difficulty: 5.1618, stability: 3.7145, retrievability: 1, lastReviewed: T0.toISOString(), reps: 1, lapses: 0 });
		assert.equal(review(null, 1, T0).lapses, 1);
	});

	it("second review at t = S matches the reference values", () => {
		const first = review(null, 3, T0);
		const at = new Date(T0.getTime() + 3.7145 * DAY);
		close(retrievabilityAt(first, at), 0.9);
		close(review(first, 2, at).stability, 6.072946287753505);
		close(review(first, 3, at).stability, 14.094985421450287);
		close(review(first, 4, at).stability, 33.5635858293803);
		close(review(first, 1, at).stability, 1.418524828653778);
		close(review(first, 1, at).difficulty, 6.901155);
		close(review(first, 3, at).difficulty, 5.1618);
		assert.equal(review(first, 1, at).lapses, 1);
		assert.equal(review(first, 3, at).reps, 2);
	});

	it("misconception reset returns stability to the Again seed without touching difficulty", () => {
		const s = review(review(null, 3, T0), 3, new Date(T0.getTime() + 4 * DAY));
		const reset = resetStability(s);
		assert.equal(reset.stability, 0.4872);
		assert.equal(reset.difficulty, s.difficulty);
		assert.equal(reset.lapses, s.lapses);
	});
});
