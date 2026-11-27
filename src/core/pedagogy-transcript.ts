/**
 * Pedagogy v2 transcript scans (owner 2026-11-27): the evidence the
 * server-side gates read from the native record — answered probes, checks
 * after a detour push, Productive Failure attempts, the practice ladder
 * history and submission confidence. Pure, browser-safe.
 *
 * A call counts only through a clean result (the record's honest-
 * activation rule): errored/aborted generations and errored results are
 * skipped.
 */

import type { AssistantMessage, ToolResultMessage } from "@earendil-works/pi-ai";
import type { Confidence3, RetrievalTier, SessionBrief } from "./contracts/pedagogy.ts";
import type { LhMarkerMessage, LhMessage } from "./native-messages.ts";
import type { QuestionAnswerData } from "./question-core.ts";
import type { ConcludeOutcome, LadderStep } from "./retrieval-ladder.ts";

export interface ScannedCall {
	id: string;
	name: string;
	input: Record<string, unknown>;
	/** Index of the assistant message carrying the call. */
	index: number;
	/** The clean result, when one exists. */
	result?: ToolResultMessage & { id: string };
}

function asRecord(value: unknown): Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/** Every tool call from a successfully generated assistant message, in
 *  order, joined with its clean (non-error) result. */
export function scanToolCalls(messages: readonly LhMessage[], names?: readonly string[]): ScannedCall[] {
	const results = new Map<string, ToolResultMessage & { id: string }>();
	for (const m of messages) {
		if (m.role === "toolResult" && !m.isError) results.set(m.toolCallId, m as ToolResultMessage & { id: string });
	}
	const out: ScannedCall[] = [];
	messages.forEach((m, index) => {
		if (m.role !== "assistant") return;
		const a = m as AssistantMessage;
		if (a.stopReason === "error" || a.stopReason === "aborted") return;
		for (const block of a.content) {
			if (block.type !== "toolCall" || (names && !names.includes(block.name))) continue;
			const result = results.get(block.id);
			out.push({ id: block.id, name: block.name, input: asRecord(block.arguments), index, ...(result ? { result } : {}) });
		}
	});
	return out;
}

/** The learner's answer on a question call (null = unanswered/dismissed). */
export function answerOf(call: ScannedCall): QuestionAnswerData | null {
	const details = call.result?.details as unknown as QuestionAnswerData | null | undefined;
	if (!details || typeof details !== "object" || details.dismissed) return null;
	return typeof details.answeredAt === "string" ? details : null;
}

// ─── intake ──────────────────────────────────────────────────────────────────

/** The latest answered intake probe (the v2 `probe` call). */
export function latestAnsweredProbe(messages: readonly LhMessage[]): { call: ScannedCall; answer: QuestionAnswerData } | null {
	const calls = scanToolCalls(messages, ["probe"]);
	for (let i = calls.length - 1; i >= 0; i--) {
		const answer = answerOf(calls[i]!);
		if (answer) return { call: calls[i]!, answer };
	}
	return null;
}

/** The intake tools whose clean result can carry `briefed: true`. */
export const INTAKE_CONCLUDING_TOOLS = ["record_probe", "next_probe", "propose_candidate_dag"] as const;

/** The v2 intake's conclusion: a clean intake-tool result that carries the
 *  compiled SessionBrief. This is the teacher-construction seam for v2
 *  sessions (v1 keeps probe_done). */
export function intakeConcluded(messages: readonly LhMessage[]): boolean {
	return scanToolCalls(messages, INTAKE_CONCLUDING_TOOLS).some((c) => (c.result?.details as unknown as { briefed?: unknown } | undefined)?.briefed === true);
}

/** Index of the handoff marker carrying a SessionBrief (the v2 context
 *  cut), or -1. */
export function briefCutIndex(messages: readonly LhMessage[]): number {
	for (let i = messages.length - 1; i >= 0; i--) {
		const m = messages[i]!;
		if (m.role === "custom" && (m as LhMarkerMessage).customType === "probe-handoff" && asRecord((m as LhMarkerMessage).details).brief) return i;
	}
	return -1;
}

export function briefOf(messages: readonly LhMessage[]): SessionBrief | null {
	const i = briefCutIndex(messages);
	return i < 0 ? null : (asRecord((messages[i] as LhMarkerMessage).details).brief as SessionBrief);
}

// ─── teaching ────────────────────────────────────────────────────────────────

/** Teach checks (quiz/explain, type check) tagged `nodeId`, posed after the
 *  call `afterCallId` (or anywhere when absent), with their answers. */
export function checksOnNode(messages: readonly LhMessage[], nodeId: string, afterCallId?: string): Array<{ call: ScannedCall; answer: QuestionAnswerData | null }> {
	const calls = scanToolCalls(messages);
	let start = 0;
	if (afterCallId) {
		const at = calls.findIndex((c) => c.id === afterCallId);
		if (at < 0) return [];
		start = at + 1;
	}
	return calls
		.slice(start)
		.filter((c) => (c.name === "quiz" || c.name === "explain") && c.input.nodeId === nodeId && c.input.type === "check")
		.map((call) => ({ call, answer: answerOf(call) }));
}

/** Is an answered check correct? Quiz: the client grade. Explain: the
 *  teacher's recorded verdict (judge_recall), keyed by call id. */
export function checkCorrect(call: ScannedCall, answer: QuestionAnswerData | null, recallVerdicts: Readonly<Record<string, boolean>>): boolean | null {
	if (!answer) return null;
	if (call.name === "quiz") return answer.correct === true ? true : answer.correct === false || answer.dontKnow ? false : null;
	return recallVerdicts[call.id] ?? null;
}

/** Productive Failure attempts on a node, oldest first. */
export function attemptsOnNode(messages: readonly LhMessage[], nodeId: string): Array<{ call: ScannedCall; text: string | null }> {
	return scanToolCalls(messages, ["attempt"])
		.filter((c) => c.input.nodeId === nodeId)
		.map((call) => {
			const answer = answerOf(call);
			return { call, text: answer ? (answer.text ?? answer.other ?? (answer.dontKnow ? "(I don't know)" : "")) : null };
		});
}

/** The plan node the latest tagged teach question is about (the derived
 *  current node — the same rule the plan map uses). */
export function currentPlanNode(messages: readonly LhMessage[], known: ReadonlySet<string>): string | null {
	const calls = scanToolCalls(messages);
	for (let i = calls.length - 1; i >= 0; i--) {
		const c = calls[i]!;
		if ((c.name === "quiz" || c.name === "explain" || c.name === "attempt" || c.name === "worked_example") && typeof c.input.nodeId === "string" && known.has(c.input.nodeId)) return c.input.nodeId;
	}
	return null;
}

// ─── practice ────────────────────────────────────────────────────────────────

export interface ConcludedProblem {
	problemCallId: string;
	concludeCallId: string;
	targets: string[];
	tier: RetrievalTier;
	selfExplanation: boolean;
	outcome: ConcludeOutcome;
}

const TIERS = new Set(["Recognition", "CuedRecall", "FreeRecall"]);
const OUTCOMES = new Set(["solved", "solvedWithHints", "movedOn", "surrendered", "dismissed"]);

/** Every concluded native problem, oldest first (pose → conclude pairs). */
export function concludedProblems(messages: readonly LhMessage[]): ConcludedProblem[] {
	const out: ConcludedProblem[] = [];
	let open: ScannedCall | null = null;
	for (const c of scanToolCalls(messages, ["problem", "conclude"])) {
		if (!c.result) continue;
		if (c.name === "problem") {
			open = c;
			continue;
		}
		if (!open) continue;
		const outcome = typeof c.input.outcome === "string" && OUTCOMES.has(c.input.outcome) ? (c.input.outcome as ConcludeOutcome) : "movedOn";
		const targets = Array.isArray(open.input.target) ? open.input.target.filter((t): t is string => typeof t === "string") : [];
		const tier = typeof open.input.tier === "string" && TIERS.has(open.input.tier) ? (open.input.tier as RetrievalTier) : "FreeRecall";
		out.push({ problemCallId: open.id, concludeCallId: c.id, targets, tier, selfExplanation: open.input.selfExplanation === true, outcome });
		open = null;
	}
	return out;
}

/** The ladder history of one target (oldest first). */
export function ladderHistory(messages: readonly LhMessage[], target: string): LadderStep[] {
	return concludedProblems(messages)
		.filter((p) => p.targets.includes(target))
		.map((p) => ({ tier: p.tier, outcome: p.outcome }));
}

export interface Submission {
	messageId: string;
	text: string;
	confidence?: Confidence3;
}

/** The learner's thinking submissions on one problem, in order. */
export function submissionsFor(messages: readonly LhMessage[], problemCallId: string): Submission[] {
	const out: Submission[] = [];
	for (const m of messages) {
		if (m.role !== "custom" || (m as LhMarkerMessage).customType !== "practice-thinking") continue;
		const d = asRecord((m as LhMarkerMessage).details);
		if (d.problemCallId !== problemCallId) continue;
		const confidence = d.confidence === "Guessing" || d.confidence === "Unsure" || d.confidence === "Certain" ? d.confidence : undefined;
		out.push({ messageId: m.id, text: typeof d.text === "string" ? d.text : "", ...(confidence ? { confidence } : {}) });
	}
	return out;
}
