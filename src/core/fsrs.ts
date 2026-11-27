/**
 * FSRS-4.5 scheduler math (owner, 2026-11-27: the 17 published default
 * weights, fixed decay −0.5, no optimizer). Pure and deterministic.
 *
 * Source: open-spaced-repetition/awesome-fsrs wiki, "The Algorithm" —
 * the FSRS-4.5 forgetting curve and defaults; the remaining formulas are
 * the FSRS v4 ones FSRS-4.5 inherits (linear initial difficulty, mean
 * reversion toward D0(3)).
 *
 *   R(t,S)   = (1 + FACTOR·t/S)^DECAY,  DECAY = −0.5, FACTOR = 19/81
 *   S0(G)    = w[G−1]
 *   D0(G)    = w4 − (G−3)·w5                       (clamped to [1, 10])
 *   D'(D,G)  = w7·D0(3) + (1−w7)·(D − w6·(G−3))     (clamped to [1, 10])
 *   S'r      = S·(e^w8·(11−D)·S^−w9·(e^(w10·(1−R))−1)·[w15 if Hard]·[w16 if Easy] + 1)
 *   S'f      = w11·D^−w12·((S+1)^w13 − 1)·e^(w14·(1−R))
 */

import type { FsrsGrade, FsrsState } from "./contracts/pedagogy.ts";

export const FSRS45_WEIGHTS: readonly number[] = Object.freeze([
	0.4872, 1.4003, 3.7145, 13.8206, 5.1618, 1.2298, 0.8975, 0.031, 1.6474, 0.1367, 1.0461, 2.1072, 0.0793, 0.3246, 1.587,
	0.2272, 2.8755,
]);

export const FSRS_DECAY = -0.5;
export const FSRS_FACTOR = 19 / 81;
const MIN_STABILITY = 0.01;
const DAY_MS = 24 * 60 * 60 * 1000;

const w = (i: number): number => FSRS45_WEIGHTS[i]!;
const clampDifficulty = (d: number): number => Math.min(10, Math.max(1, d));

/** Probability of recall after `elapsedDays` at stability `stability`. */
export function forgettingCurve(elapsedDays: number, stability: number): number {
	return Math.pow(1 + (FSRS_FACTOR * Math.max(0, elapsedDays)) / Math.max(MIN_STABILITY, stability), FSRS_DECAY);
}

/** Days until retrievability falls to `desired` (0 < desired < 1). */
export function nextIntervalDays(stability: number, desired = 0.9): number {
	return (stability / FSRS_FACTOR) * (Math.pow(desired, 1 / FSRS_DECAY) - 1);
}

export function initialStability(grade: FsrsGrade): number {
	return Math.max(MIN_STABILITY, w(grade - 1));
}

export function initialDifficulty(grade: FsrsGrade): number {
	return clampDifficulty(w(4) - (grade - 3) * w(5));
}

export function nextDifficulty(difficulty: number, grade: FsrsGrade): number {
	const target = w(4); // D0(3) before clamping — the mean-reversion anchor
	return clampDifficulty(w(7) * target + (1 - w(7)) * (difficulty - w(6) * (grade - 3)));
}

export function stabilityAfterRecall(difficulty: number, stability: number, retrievability: number, grade: 2 | 3 | 4): number {
	const hard = grade === 2 ? w(15) : 1;
	const easy = grade === 4 ? w(16) : 1;
	const growth = Math.exp(w(8)) * (11 - difficulty) * Math.pow(stability, -w(9)) * (Math.exp(w(10) * (1 - retrievability)) - 1) * hard * easy;
	return Math.max(MIN_STABILITY, stability * (growth + 1));
}

export function stabilityAfterForgetting(difficulty: number, stability: number, retrievability: number): number {
	const s = w(11) * Math.pow(difficulty, -w(12)) * (Math.pow(stability + 1, w(13)) - 1) * Math.exp(w(14) * (1 - retrievability));
	// A lapse never raises stability.
	return Math.max(MIN_STABILITY, Math.min(stability, s));
}

function elapsedDays(fromIso: string, now: Date): number {
	const from = Date.parse(fromIso);
	if (!Number.isFinite(from)) return 0;
	return Math.max(0, (now.getTime() - from) / DAY_MS);
}

/** Current retrievability of a reviewed item. */
export function retrievabilityAt(state: FsrsState, now: Date): number {
	return forgettingCurve(elapsedDays(state.lastReviewed, now), state.stability);
}

/** Apply one graded review. `state` null = the first review. */
export function review(state: FsrsState | null, grade: FsrsGrade, now: Date): FsrsState {
	const at = now.toISOString();
	if (state === null) {
		return {
			difficulty: initialDifficulty(grade),
			stability: initialStability(grade),
			retrievability: 1,
			lastReviewed: at,
			reps: 1,
			lapses: grade === 1 ? 1 : 0,
		};
	}
	const r = retrievabilityAt(state, now);
	const stability = grade === 1
		? stabilityAfterForgetting(state.difficulty, state.stability, r)
		: stabilityAfterRecall(state.difficulty, state.stability, r, grade);
	return {
		difficulty: nextDifficulty(state.difficulty, grade),
		stability,
		retrievability: r,
		lastReviewed: at,
		reps: state.reps + 1,
		lapses: state.lapses + (grade === 1 ? 1 : 0),
	};
}

/** Misconception reset (owner, 2026-11-27): stability returns to the
 *  first-review Again value. Applied after the Again review that records
 *  the miss, so the lapse is counted once; difficulty is untouched. */
export function resetStability(state: FsrsState): FsrsState {
	return { ...state, stability: initialStability(1) };
}
