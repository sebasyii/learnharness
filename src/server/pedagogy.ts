/**
 * Pedagogy v2 turn hook (owner 2026-11-27 — docs/pedagogy-upgrade-plan.md):
 * runs in the turn composition root once a turn is admitted, on sessions
 * stamped v2 only. Returns extra native appends (written ahead with the
 * input) and applies the deterministic side effects:
 *
 *  - teaching: every newly answered quiz `check` on a plan node linked to
 *    propositions updates the mastery overlay (Taught; Good/Again,
 *    Recognition credit); a plan-feedback input marks the node (Held /
 *    Skipped) and Already Know seeds Imported entries; an answered
 *    `attempt` appends the attempts marker; a new current node appends its
 *    curated highlights (node-sources).
 *  - practice: between problems, the interleaved practice queue (target +
 *    siblings + one overdue proposition, each with its required tier).
 */

import type { ChatRecord, PedagogyState } from "../core/contracts.ts";
import type { TurnInput } from "../core/input-events.ts";
import { activeProblemOf, hasProbeDone, newContextMarker, type LhMarkerMessage, type LhMessage } from "../core/native-messages.ts";
import { answerOf, attemptsOnNode, concludedProblems, currentPlanNode, ladderHistory, scanToolCalls } from "../core/pedagogy-transcript.ts";
import { applyToOverlay, entryRetrievability } from "../core/mastery-overlay.ts";
import { requiredTier, selectInterleaved, teachingGrade } from "../core/retrieval-ladder.ts";
import { formatNodeSources, sourcesForNode } from "../core/source-cache.ts";
import { repairTarget } from "../core/detour-stack.ts";
import type { Stores } from "./stores.ts";

type PedagogyStores = Pick<Stores, "chatStore" | "masteryStore" | "sourceCacheStore" | "graphStore">;

function linkedPropositions(state: PedagogyState, nodeId: string): string[] {
	if (state.plan) return state.plan.links[nodeId] ?? [];
	return state.intake?.dag?.nodes.find((n) => n.id === nodeId)?.propositionIds ?? [];
}

export function pedagogyTurnAppends(stores: PedagogyStores, record: ChatRecord, appends: readonly LhMessage[], input: TurnInput, now = new Date()): LhMessage[] {
	const state = record.pedagogy;
	if (state?.v2 !== true) return [];
	const messages = [...record.messages, ...appends];
	return record.kind === "practice" ? practiceAppends(stores, record, messages, input, now) : teachingAppends(stores, record, state, messages, input, now);
}

function teachingAppends(stores: PedagogyStores, record: ChatRecord, state: PedagogyState, messages: LhMessage[], input: TurnInput, now: Date): LhMessage[] {
	const out: LhMessage[] = [];
	let next: PedagogyState = state;

	// 1. Newly answered quiz checks → the overlay (linked nodes only).
	const graded = new Set(state.gradedChecks ?? []);
	const fresh = scanToolCalls(messages, ["quiz"]).filter((c) => c.input.type === "check" && !graded.has(c.id) && answerOf(c) !== null);
	if (fresh.length > 0) {
		const updates = fresh.flatMap((c) => {
			const answer = answerOf(c)!;
			const nodeId = typeof c.input.nodeId === "string" ? c.input.nodeId : "";
			const grade = teachingGrade(answer.correct === true && !answer.dontKnow, "quiz");
			return linkedPropositions(state, nodeId).map((id) => ({ id, event: { grade: grade.grade, creditedTier: grade.creditedTier, source: "Taught" as const, at: now } }));
		});
		if (updates.length > 0) stores.masteryStore.update((overlay) => applyToOverlay(overlay, updates));
		next = { ...next, gradedChecks: [...graded, ...fresh.map((c) => c.id)] };
	}

	// 2. Plan feedback → node marks (+ Imported entries for Already Know).
	if (input.type === "plan-feedback") {
		if (input.action === "already-know") {
			const linked = linkedPropositions(state, input.nodeId);
			if (linked.length > 0) stores.masteryStore.update((overlay) => applyToOverlay(overlay, linked.map((id) => ({ id, imported: true as const }))));
			next = { ...next, nodeMarks: { ...(next.nodeMarks ?? {}), [input.nodeId]: "Held" } };
		} else if (input.action === "skip") {
			next = { ...next, nodeMarks: { ...(next.nodeMarks ?? {}), [input.nodeId]: "Skipped" } };
		}
	}

	// 3. An answered attempt → the attempts marker for its node.
	if (input.type === "answer") {
		const call = scanToolCalls(messages, ["attempt"]).find((c) => c.id === input.toolCallId);
		const nodeId = typeof call?.input.nodeId === "string" ? call.input.nodeId : null;
		if (nodeId) {
			const attempts = attemptsOnNode(messages, nodeId).filter((a) => a.text !== null);
			const title = record.tree?.nodes.find((n) => n.id === nodeId)?.title ?? nodeId;
			const lines = [`[Productive Failure attempts on "${title}" (${nodeId})] — open the teaching by contrasting these with the canonical concept: what each attempt's model predicts, where it breaks, and why the canonical one does not.`, ""];
			attempts.forEach((a, i) => lines.push(`Attempt ${i + 1}: ${a.text}`));
			out.push(newContextMarker("attempts", lines.join("\n"), { nodeId, attempts: attempts.map((a) => a.text) }));
		}
	}

	// 4. A new current node → its curated highlights.
	if (hasProbeDone(messages) && record.tree) {
		const known = new Set(record.tree.nodes.map((n) => n.id));
		const current = currentPlanNode(messages, known);
		if (current && current !== state.groundedNode) {
			const node = record.tree.nodes.find((n) => n.id === current)!;
			const sourceIds = state.intake?.dag?.nodes.find((n) => n.id === current)?.sourceIds ?? [];
			const cache = stores.sourceCacheStore.read(record.id);
			out.push(newContextMarker("node-sources", formatNodeSources(node, sourcesForNode(cache, sourceIds)), { nodeId: current, sourceIds }));
			next = { ...next, groundedNode: current };
		}
	}

	if (next !== state) stores.chatStore.updatePedagogy(record.id, () => next);
	return out;
}

function practiceAppends(stores: PedagogyStores, record: ChatRecord, messages: LhMessage[], input: TurnInput, now: Date): LhMessage[] {
	// A dismissed problem (its synthesized conclude rides this input) is a
	// surrender: Again for its targets.
	const freshCalls = new Set(messages.slice(record.messages.length).flatMap((m) => (m.role === "assistant" ? m.content.flatMap((b) => (b.type === "toolCall" ? [b.id] : [])) : [])));
	const dismissed = concludedProblems(messages).filter((p) => p.outcome === "dismissed" && freshCalls.has(p.concludeCallId));
	const dismissedTargets = dismissed.flatMap((p) => p.targets);
	if (dismissedTargets.length > 0) {
		stores.masteryStore.update((overlay) => applyToOverlay(overlay, dismissedTargets.map((id) => ({ id, event: { grade: 1 as const, creditedTier: null, source: "Practiced" as const, at: now } }))));
	}
	// Only where the next problem is about to be chosen: the session's first
	// turn and the learner's explicit "Next problem" go-ahead.
	if (activeProblemOf(messages)) return [];
	const firstTurn = !scanToolCalls(messages, ["problem"]).length && !messages.some((m) => m.role === "custom" && (m as LhMarkerMessage).customType === "practice-queue");
	if (input.type !== "next" && !firstTurn) return [];
	const graphContext = messages.find((m) => m.role === "custom" && (m as LhMarkerMessage).customType === "graph-context") as LhMarkerMessage | undefined;
	const picks = ((graphContext?.details as { propositions?: Array<{ id: string }> } | undefined)?.propositions ?? []).map((p) => p.id);
	const concluded = concludedProblems(messages);
	const pool = [...new Set([...picks, ...concluded.flatMap((p) => p.targets)])];
	const overlay = stores.masteryStore.read();
	const repair = repairTarget(record.pedagogy?.detours);
	let target = repair;
	if (!target && pool.length > 0) {
		const last = concluded.at(-1)?.targets ?? [];
		const r = (id: string) => entryRetrievability(overlay.entries[id], now) ?? 0;
		const ranked = [...pool].sort((a, b) => r(a) - r(b) || (a < b ? -1 : 1));
		target = ranked.find((id) => !last.includes(id)) ?? ranked[0]!;
	}
	if (!target) return [];
	const chains = stores.graphStore.readChains().map((c) => ({ premises: c.premises, conclusion: c.conclusion }));
	const set = selectInterleaved(target, chains, overlay, now);
	const names = new Map(stores.graphStore.readNodes().map((n) => [n.id, n.name]));
	const line = (id: string, role: string) => `- [${id}] ${names.get(id) ?? id} — ${role}; required tier: ${requiredTier(ladderHistory(messages, id))}`;
	const lines = [
		"[Practice queue] — from the learner's mastery record; interleave these, never block one target.",
		"",
		line(set.target, repair ? "target — SELF-EXPLANATION REPAIR due (pose with selfExplanation: true)" : "target"),
		...set.siblings.map((id) => line(id, "sibling")),
		...(set.overdue ? [line(set.overdue, "overdue review")] : []),
	];
	return [newContextMarker("practice-queue", lines.join("\n"), { ...set, repair: repair !== null })];
}
