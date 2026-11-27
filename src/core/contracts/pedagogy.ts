/**
 * Pedagogy v2 contracts (opt-in, owner 2026-11-27 — docs/pedagogy-upgrade-plan.md).
 *
 * Pure types shared by the intake (graph binary search), the FSRS mastery
 * overlay, the detour stack, the practice retrieval ladder and source
 * curation. Everything here is browser-safe data: no IO, no node builtins.
 */

// ─── intake: framing the goal ────────────────────────────────────────────────

/** How deep the learner wants to hold the goal. */
export type MasteryBar = "Intuition" | "Applied" | "Rigorous";
export const MASTERY_BARS: readonly MasteryBar[] = ["Intuition", "Applied", "Rigorous"];

/** An adjacent domain the learner already knows — a bridge for analogies. */
export interface TransferAnchor {
	domain: string;
	note?: string;
}

// ─── intake: the hidden candidate DAG ────────────────────────────────────────

export interface CandidateNode {
	/** Permanent lowercase slug (the plan-map slug grammar). */
	id: string;
	title: string;
	summary?: string;
	/** A milestone is a major station on the path; each carries a contrast case. */
	milestone: boolean;
	/** The confusable / wrong model this milestone is defined against. */
	contrastCase?: string;
	/** Curated source ids (`s1`, …) grounding this node. */
	sourceIds: string[];
	/** Knowledge-graph proposition ids (`n_…`) this node corresponds to —
	 *  the mastery overlay key (Q2). Empty = unlinked (always included). */
	propositionIds: string[];
}

/** `from` must be understood before `to`. */
export interface CandidateEdge {
	from: string;
	to: string;
}

export interface CandidateDag {
	nodes: CandidateNode[];
	edges: CandidateEdge[];
	/** The goal sink every node must reach. */
	goal: string;
}

// ─── intake: the graph binary search ─────────────────────────────────────────

export type NodeKnowledge = "Unknown" | "Held" | "LikelyHeld" | "Missing" | "Blocked";
export type ProbeKind = "TwoTier" | "Prediction" | "SpotTheFlaw";
export type ProbeOutcome = "Pass" | "Fail";

/** The hard cap on recorded intake probes (owner, 2026-11-27). */
export const MAX_INTAKE_PROBES = 6;

export interface ProbeRecord {
	nodeId: string;
	kind: ProbeKind;
	outcome: ProbeOutcome;
	/** The misconception the answer revealed, in the model's words. */
	misconception?: string;
	/** The answered `probe` call this outcome was recorded for. */
	callId?: string;
	at: string;
}

/** The probe the server selected and is waiting on. */
export interface PendingProbe {
	nodeId: string;
	kind: ProbeKind;
}

/** Everything the intake has established — persisted on the chat record. */
export interface IntakeState {
	goal?: string;
	masteryBar?: MasteryBar;
	transferAnchors: TransferAnchor[];
	/** true once curate_sources ran (with or without results). */
	curated?: boolean;
	dag?: CandidateDag;
	states: Record<string, NodeKnowledge>;
	probes: ProbeRecord[];
	pending?: PendingProbe;
	/** Nodes the mastery overlay pruned (R ≥ 0.85 verified by FreeRecall) —
	 *  marked Held without a probe. */
	overlayHeld?: string[];
	/** Nodes the mastery overlay flags for a 1-turn warm-up. */
	warmups?: string[];
	/** Set once the SessionBrief was compiled and the handoff queued. */
	brief?: SessionBrief;
}

export interface BriefNode {
	id: string;
	title: string;
	propositionIds: string[];
}

/** The compact handoff the teacher starts from (its context begins here). */
export interface SessionBrief {
	goal: string;
	goalNodeId: string;
	masteryBar: MasteryBar | null;
	transferAnchors: TransferAnchor[];
	held: BriefNode[];
	likelyHeld: BriefNode[];
	missing: BriefNode[];
	blocked: BriefNode[];
	/** Never probed or inferred — must be checked before building on them. */
	untested: BriefNode[];
	/** Held because the mastery record pruned them (subset of held). */
	fromMasteryRecord: string[];
	/** One free-recall warm-up check each, never re-teaching. */
	warmup: BriefNode[];
	misconceptions: Array<{ nodeId: string; text: string }>;
	probes: number;
	/** Curated source ids, for the teacher's grounding. */
	sourceIds: string[];
}

// ─── mastery overlay (FSRS) ──────────────────────────────────────────────────

export type RetrievalTier = "Recognition" | "CuedRecall" | "FreeRecall";
/** Weakest → strongest. */
export const RETRIEVAL_TIERS: readonly RetrievalTier[] = ["Recognition", "CuedRecall", "FreeRecall"];

export type MasterySource = "Imported" | "Taught" | "Practiced";

/** FSRS grades: 1 Again, 2 Hard, 3 Good, 4 Easy. */
export type FsrsGrade = 1 | 2 | 3 | 4;

export interface FsrsState {
	difficulty: number;
	stability: number;
	/** Retrievability at the moment of the last review (before it). */
	retrievability: number;
	/** ISO timestamp of the last review. */
	lastReviewed: string;
	reps: number;
	lapses: number;
}

export interface MasteryEntry {
	/** null until the first graded review (e.g. an Imported-only entry). */
	fsrs: FsrsState | null;
	highestRetrievalTier: RetrievalTier | null;
	/** Every source that has contributed evidence (set semantics, sorted). */
	sources: MasterySource[];
	/** The latest flagged misconception, if any. */
	misconception?: { at: string; note?: string };
}

/** The on-disk overlay: keyed by knowledge-graph proposition id. */
export interface MasteryOverlay {
	version: 1;
	entries: Record<string, MasteryEntry>;
}

export type PlanningAction = "prune" | "warmup" | "include";

// ─── practice ────────────────────────────────────────────────────────────────

export type Confidence3 = "Guessing" | "Unsure" | "Certain";
export const CONFIDENCE_LEVELS: readonly Confidence3[] = ["Guessing", "Unsure", "Certain"];

// ─── detours ─────────────────────────────────────────────────────────────────

/** Teaching: B paused while prerequisite X is inserted and verified. */
export interface PrerequisiteDetour {
	kind: "prerequisite";
	/** The plan node to resume (B). */
	resume: string;
	/** The inserted prerequisite node (X). */
	node: string;
	/** The detour_start tool call — verification evidence must come after it. */
	pushedBy: string;
	pushedAt: string;
}

/** Practice: a self-explanation repair after a confident miss. */
export interface SelfExplanationDetour {
	kind: "self-explanation";
	/** The proposition id to repair. */
	target: string;
	/** The conclude call that flagged the misconception. */
	pushedBy: string;
	pushedAt: string;
}

export type DetourFrame = PrerequisiteDetour | SelfExplanationDetour;

// ─── source curation ─────────────────────────────────────────────────────────

export type SourceKind = "primary" | "pitfall";

export interface SourceRecord {
	/** Session-local id: s1, s2, … (citation markers reference these). */
	id: string;
	url: string;
	title: string;
	highlights: string[];
	kind: SourceKind;
	/** The query that found it. */
	query: string;
	fetchedAt: string;
}

/** The per-session curated sources (data/sources/<chatId>/sources.json). */
export interface SourceCache {
	version: 1;
	sources: SourceRecord[];
}

/** 7 days (owner, 2026-11-27). */
export const SOURCE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

// ─── plan frontier feedback ──────────────────────────────────────────────────

export type PlanFeedbackAction = "already-know" | "go-deeper" | "skip";

// ─── the session's pedagogy state (ChatRecord.pedagogy) ──────────────────────

/** A frontier action's lasting mark on a plan node. */
export type PlanNodeMark = "Held" | "Skipped";

/** Present only on sessions created while pedagogy v2 was enabled — the
 *  stamp (owner, 2026-11-27): the flow never changes mid-session. */
export interface PedagogyState {
	v2: true;
	intake?: IntakeState;
	/** The DetourStack (teaching prerequisites, practice repairs). */
	detours?: DetourFrame[];
	/** Frontier actions on plan nodes (Already Know → Held, Skip → Skipped). */
	nodeMarks?: Record<string, PlanNodeMark>;
	/** The plan node whose highlights were last injected (node-sources). */
	groundedNode?: string;
	/** Plan-node metadata from the latest plan_init: proposition links (the
	 *  overlay key) and milestones (Productive Failure gate). */
	plan?: { links: Record<string, string[]>; milestones: string[] };
	/** The teacher's verdicts on free-recall checks, by tool call id. */
	recallVerdicts?: Record<string, boolean>;
	/** Quiz checks already written to the mastery overlay (call ids). */
	gradedChecks?: string[];
}
