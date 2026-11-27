/**
 * The practice retrieval ladder, confidence calibration, FSRS grade
 * mapping and interleaving (pedagogy v2, owner 2026-11-27). Pure.
 *
 * Ladder: problems default to FreeRecall; after a failed conclude on a
 * target, the next problem on it must be exactly one tier lower
 * (FreeRecall → CuedRecall → Recognition); a success climbs back to
 * FreeRecall. Only unassisted FreeRecall counts as mastery.
 *
 * Grade mapping (owner):
 *   practice — solved with rung null/R0/R1 → Good; R2+ → Hard;
 *              movedOn/surrendered/dismissed → Again. Credited tier: the
 *              problem's tier when unassisted (rung null/R0), capped at
 *              CuedRecall when hinted, none when not solved.
 *   calibration — Certain + wrong first claim → Again + misconception;
 *              Guessing + right first claim → at most Hard.
 *   teaching — a graded check: correct → Good (quiz credits Recognition,
 *              explain FreeRecall); wrong → Again. Easy is never assigned.
 */

import type { Confidence3, FsrsGrade, MasteryOverlay, RetrievalTier } from "./contracts/pedagogy.ts";
import { entryRetrievability, overdueIds, tierRank } from "./mastery-overlay.ts";

export type ConcludeOutcome = "solved" | "solvedWithHints" | "movedOn" | "surrendered" | "dismissed";
export type HintRung = "R0" | "R1" | "R2" | "R3" | "R4" | "R5" | null;

export function isSolved(outcome: ConcludeOutcome): boolean {
	return outcome === "solved" || outcome === "solvedWithHints";
}

export function tierBelow(tier: RetrievalTier): RetrievalTier {
	return tier === "FreeRecall" ? "CuedRecall" : "Recognition";
}

/** A concluded problem on one target, oldest first. */
export interface LadderStep {
	tier: RetrievalTier;
	outcome: ConcludeOutcome;
}

/** The tier the next problem on a target must use. */
export function requiredTier(history: readonly LadderStep[]): RetrievalTier {
	const last = history.at(-1);
	if (!last || isSolved(last.outcome)) return "FreeRecall";
	return tierBelow(last.tier);
}

/** Unassisted = no hint, or only an attention redirect (R0). */
export function unassisted(rung: HintRung): boolean {
	return rung === null || rung === "R0";
}

/** Mastery: only unassisted FreeRecall. */
export function masteredBy(tier: RetrievalTier, rung: HintRung, outcome: ConcludeOutcome): boolean {
	return tier === "FreeRecall" && isSolved(outcome) && unassisted(rung);
}

export interface Calibration {
	/** The grade cap/override calibration imposes (null = none). */
	grade: FsrsGrade | null;
	misconception: boolean;
}

/** Confidence × correctness of the first claimed answer. */
export function calibrate(confidence: Confidence3 | undefined, correct: boolean | undefined): Calibration {
	if (confidence === "Certain" && correct === false) return { grade: 1, misconception: true };
	if (confidence === "Guessing" && correct === true) return { grade: 2, misconception: false };
	return { grade: null, misconception: false };
}

export interface PracticeGradeInput {
	outcome: ConcludeOutcome;
	rung: HintRung;
	tier: RetrievalTier;
	firstClaimCorrect?: boolean;
	confidence?: Confidence3;
}

export interface GradeResult {
	grade: FsrsGrade;
	creditedTier: RetrievalTier | null;
	misconception: boolean;
}

export function practiceGrade(input: PracticeGradeInput): GradeResult {
	const solved = isSolved(input.outcome);
	let grade: FsrsGrade = !solved ? 1 : input.rung === null || input.rung === "R0" || input.rung === "R1" ? 3 : 2;
	let creditedTier: RetrievalTier | null = !solved
		? null
		: unassisted(input.rung) || tierRank(input.tier) <= tierRank("CuedRecall") ? input.tier : "CuedRecall";
	const cal = calibrate(input.confidence, input.firstClaimCorrect);
	if (cal.misconception) {
		grade = 1;
		creditedTier = null;
	} else if (cal.grade !== null && grade > cal.grade) grade = cal.grade;
	return { grade, creditedTier, misconception: cal.misconception };
}

export function teachingGrade(correct: boolean, tool: "quiz" | "explain"): GradeResult {
	return correct
		? { grade: 3, creditedTier: tool === "explain" ? "FreeRecall" : "Recognition", misconception: false }
		: { grade: 1, creditedTier: null, misconception: false };
}

// ─── interleaving ────────────────────────────────────────────────────────────

export interface ChainLike {
	premises: readonly string[];
	conclusion: string;
}

/** Siblings (owner Q13): co-premises of any chain where P is a premise,
 *  plus other propositions concluded from any of P's own premises. */
export function siblingsOf(id: string, chains: readonly ChainLike[]): string[] {
	const out = new Set<string>();
	const ownPremises = new Set<string>();
	for (const c of chains) {
		if (c.premises.includes(id)) for (const p of c.premises) out.add(p);
		if (c.conclusion === id) for (const p of c.premises) ownPremises.add(p);
	}
	for (const c of chains) if (c.premises.some((p) => ownPremises.has(p))) out.add(c.conclusion);
	out.delete(id);
	return [...out].sort();
}

export interface InterleavedSet {
	target: string;
	siblings: string[];
	overdue: string | null;
}

/** Target + up to 2 siblings (lowest retrievability first; never-reviewed
 *  rank as 0; then id) + the most-overdue other proposition (R < 0.85). */
export function selectInterleaved(target: string, chains: readonly ChainLike[], overlay: MasteryOverlay, now: Date, siblingCount = 2): InterleavedSet {
	const r = (id: string) => entryRetrievability(overlay.entries[id], now) ?? 0;
	const siblings = siblingsOf(target, chains)
		.sort((a, b) => r(a) - r(b) || (a < b ? -1 : 1))
		.slice(0, siblingCount);
	const taken = new Set([target, ...siblings]);
	const overdue = overdueIds(overlay, now).find((id) => !taken.has(id)) ?? null;
	return { target, siblings, overdue };
}
