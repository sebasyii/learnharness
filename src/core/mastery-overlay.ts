/**
 * The FSRS mastery overlay (pedagogy v2, owner 2026-11-27): a separate
 * record keyed by knowledge-graph proposition id (`n_…`). The domain graph
 * stays untouched — the overlay carries only learner state. Pure
 * transforms; the store adapter (src/store/mastery-overlay.ts) persists.
 *
 * Planning thresholds (owner):
 *   R ≥ 0.85 and verified by FreeRecall      → prune
 *   R ≥ 0.85 without FreeRecall verification → warmup
 *   0.60 ≤ R < 0.85                          → warmup (a 1-turn check)
 *   R < 0.60, Imported-only, or no entry     → include
 */

import {
	RETRIEVAL_TIERS,
	type FsrsGrade,
	type MasteryEntry,
	type MasteryOverlay,
	type MasterySource,
	type PlanningAction,
	type RetrievalTier,
} from "./contracts/pedagogy.ts";
import { resetStability, retrievabilityAt, review } from "./fsrs.ts";

export const PRUNE_THRESHOLD = 0.85;
export const WARMUP_THRESHOLD = 0.6;

export function emptyOverlay(): MasteryOverlay {
	return { version: 1, entries: {} };
}

export function tierRank(tier: RetrievalTier | null | undefined): number {
	return tier ? RETRIEVAL_TIERS.indexOf(tier) : -1;
}

/** The stronger of two tiers (null = none). */
export function maxTier(a: RetrievalTier | null | undefined, b: RetrievalTier | null | undefined): RetrievalTier | null {
	return tierRank(a) >= tierRank(b) ? (a ?? null) : (b ?? null);
}

const SOURCE_ORDER: readonly MasterySource[] = ["Imported", "Taught", "Practiced"];
function withSource(sources: readonly MasterySource[], source: MasterySource): MasterySource[] {
	const set = new Set([...sources, source]);
	return SOURCE_ORDER.filter((s) => set.has(s));
}

export interface ReviewEvent {
	grade: FsrsGrade;
	/** The tier this event verified (null = no successful retrieval). */
	creditedTier: RetrievalTier | null;
	source: MasterySource;
	at: Date;
	/** A confident miss: Again + stability reset + the flag. */
	misconception?: { note?: string };
}

/** Apply one graded event to an entry (absent = a fresh entry). */
export function recordReview(entry: MasteryEntry | undefined, event: ReviewEvent): MasteryEntry {
	let fsrs = review(entry?.fsrs ?? null, event.grade, event.at);
	if (event.misconception) fsrs = resetStability(fsrs);
	return {
		fsrs,
		highestRetrievalTier: maxTier(entry?.highestRetrievalTier, event.creditedTier),
		sources: withSource(entry?.sources ?? [], event.source),
		...(event.misconception
			? { misconception: { at: event.at.toISOString(), ...(event.misconception.note ? { note: event.misconception.note } : {}) } }
			: entry?.misconception ? { misconception: entry.misconception } : {}),
	};
}

/** "Already Know": an Imported entry, only where none exists (owner Q14). */
export function recordImported(entry: MasteryEntry | undefined): MasteryEntry {
	return entry ?? { fsrs: null, highestRetrievalTier: null, sources: ["Imported"] };
}

/** Apply events to an overlay, returning a new overlay. */
export function applyToOverlay(overlay: MasteryOverlay, updates: ReadonlyArray<{ id: string; event: ReviewEvent } | { id: string; imported: true }>): MasteryOverlay {
	const entries = { ...overlay.entries };
	for (const u of updates) {
		entries[u.id] = "imported" in u ? recordImported(entries[u.id]) : recordReview(entries[u.id], u.event);
	}
	return { version: 1, entries };
}

/** Current retrievability, or null when the entry has never been graded. */
export function entryRetrievability(entry: MasteryEntry | undefined, now: Date): number | null {
	return entry?.fsrs ? retrievabilityAt(entry.fsrs, now) : null;
}

/** The planning action for one proposition. */
export function planningAction(entry: MasteryEntry | undefined, now: Date): PlanningAction {
	if (!entry || !entry.fsrs) return "include";
	if (entry.sources.every((s) => s === "Imported")) return "include";
	const r = retrievabilityAt(entry.fsrs, now);
	if (r >= PRUNE_THRESHOLD) return entry.highestRetrievalTier === "FreeRecall" ? "prune" : "warmup";
	if (r >= WARMUP_THRESHOLD) return "warmup";
	return "include";
}

const ACTION_RANK: Record<PlanningAction, number> = { prune: 0, warmup: 1, include: 2 };

/** A plan/candidate node's action: unlinked → include; linked → the
 *  weakest of its propositions (one weak premise keeps the node in). */
export function planningActionForNode(propositionIds: readonly string[], overlay: MasteryOverlay, now: Date): PlanningAction {
	if (propositionIds.length === 0) return "include";
	let action: PlanningAction = "prune";
	for (const id of propositionIds) {
		const a = planningAction(overlay.entries[id], now);
		if (ACTION_RANK[a] > ACTION_RANK[action]) action = a;
	}
	return action;
}

/** Overdue propositions (R < 0.85), most-forgotten first, then id. */
export function overdueIds(overlay: MasteryOverlay, now: Date): string[] {
	return Object.entries(overlay.entries)
		.map(([id, e]) => ({ id, r: entryRetrievability(e, now) }))
		.filter((x): x is { id: string; r: number } => x.r !== null && x.r < PRUNE_THRESHOLD)
		.sort((a, b) => a.r - b.r || (a.id < b.id ? -1 : 1))
		.map((x) => x.id);
}
