/**
 * PRACTICE — PEDAGOGY v2 (owner 2026-11-27 — docs/pedagogy-upgrade-plan.md).
 *
 * Extends the practice `problem` and `conclude` tools on v2 sessions:
 *  - problem: a required retrieval `tier` (FreeRecall by default, exactly
 *    one tier lower on a target after a failed conclude, back to FreeRecall
 *    after a success) and `selfExplanation` — required while a repair frame
 *    is open on a target.
 *  - conclude: `firstClaimSubmission` + `firstClaimCorrect` pair the first
 *    claimed answer with the learner's stated confidence; the outcome, rung
 *    and calibration become an FSRS review of each target in the mastery
 *    overlay (source Practiced). A Certain-but-wrong first claim pushes a
 *    self-explanation repair frame; a solved repair problem pops it.
 */

import { Type } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { practiceProblemInputSchema } from "../../core/practice-problems.ts";
import { RETRIEVAL_TIERS, type PedagogyState, type RetrievalTier } from "../../core/contracts/pedagogy.ts";
import type { ChatStore, MasteryStore } from "../../core/ports.ts";
import type { LhMessage } from "../../core/native-messages.ts";
import { activeProblemOf } from "../../core/native-messages.ts";
import { ladderHistory, submissionsFor } from "../../core/pedagogy-transcript.ts";
import { isSolved, practiceGrade, requiredTier, type ConcludeOutcome, type HintRung } from "../../core/retrieval-ladder.ts";
import { pushSelfExplanation, repairTarget, resolveSelfExplanation } from "../../core/detour-stack.ts";
import { applyToOverlay } from "../../core/mastery-overlay.ts";
import { invalidInputResult } from "../tool-execute.ts";

export interface PracticeV2Context {
	mastery: MasteryStore;
	updatePedagogy: ChatStore["updatePedagogy"];
	now?: () => Date;
}

const tierField = Type.Union(RETRIEVAL_TIERS.map((t) => Type.Literal(t)), {
	description: "REQUIRED — the retrieval tier: FreeRecall (default), CuedRecall (the statement carries a cue) or Recognition (the statement lists labelled options) — bare word.",
});

export const practiceProblemInputV2 = Type.Object({
	...practiceProblemInputSchema.properties,
	tier: tierField,
	selfExplanation: Type.Optional(Type.Boolean({ description: "true for a self-explanation repair demand (required while a repair is due on a target)." })),
});

export const concludeFieldsV2 = {
	firstClaimSubmission: Type.Optional(Type.Union([Type.Integer({ minimum: 1 }), Type.Null()], { description: "The submission number of the learner's FIRST claimed answer (shown in its label), or null when no answer was ever claimed." })),
	firstClaimCorrect: Type.Optional(Type.Union([Type.Boolean(), Type.Null()], { description: "Whether that first claimed answer was correct; null when no answer was claimed." })),
};

/** v2 problem-pose checks (null = admitted). */
export function problemV2Problems(messages: readonly LhMessage[], state: PedagogyState | undefined, input: { tier?: unknown; target?: string[]; selfExplanation?: boolean }): string[] {
	const problems: string[] = [];
	if (typeof input.tier !== "string" || !(RETRIEVAL_TIERS as readonly string[]).includes(input.tier)) {
		problems.push("tier is required: FreeRecall, CuedRecall or Recognition.");
		return problems;
	}
	const tier = input.tier as RetrievalTier;
	for (const target of input.target ?? []) {
		const required = requiredTier(ladderHistory(messages, target));
		if (required !== tier) problems.push(`target ${target} requires tier ${required} (the retrieval ladder), not ${tier}.`);
	}
	const repair = repairTarget(state?.detours);
	if (repair && (!input.selfExplanation || !(input.target ?? []).includes(repair))) {
		problems.push(`A self-explanation repair is due on ${repair}: pose a problem targeting it with selfExplanation: true.`);
	}
	return problems;
}

/** Apply a v2 conclude: overlay review + repair frames. Returns a note for the model. */
export function applyConcludeV2(
	ctx: PracticeV2Context,
	chatId: string,
	messages: readonly LhMessage[],
	concludeCallId: string,
	input: { outcome: ConcludeOutcome; rung: HintRung; firstClaimSubmission?: number | null; firstClaimCorrect?: boolean | null },
): string | null {
	const active = activeProblemOf(messages);
	if (!active) return null;
	const problem = active.input as { target?: string[]; tier?: RetrievalTier; selfExplanation?: boolean };
	const targets = problem.target ?? [];
	const tier = problem.tier ?? "FreeRecall";
	const submissions = submissionsFor(messages, active.toolCallId);
	const claim = typeof input.firstClaimSubmission === "number" ? submissions[input.firstClaimSubmission - 1] : undefined;
	const grade = practiceGrade({
		outcome: input.outcome,
		rung: input.rung,
		tier,
		...(typeof input.firstClaimCorrect === "boolean" ? { firstClaimCorrect: input.firstClaimCorrect } : {}),
		...(claim?.confidence ? { confidence: claim.confidence } : {}),
	});
	const at = ctx.now ? ctx.now() : new Date();
	if (targets.length > 0) {
		ctx.mastery.update((overlay) => applyToOverlay(overlay, targets.map((id) => ({
			id,
			event: { grade: grade.grade, creditedTier: grade.creditedTier, source: "Practiced" as const, at, ...(grade.misconception ? { misconception: {} } : {}) },
		}))));
	}
	ctx.updatePedagogy(chatId, (state) => {
		let detours = state?.detours ?? [];
		if (problem.selfExplanation && isSolved(input.outcome)) for (const t of targets) detours = resolveSelfExplanation(detours, t);
		if (grade.misconception) for (const t of targets) detours = pushSelfExplanation(detours, { kind: "self-explanation", target: t, pushedBy: concludeCallId, pushedAt: at.toISOString() });
		return { ...(state ?? { v2: true }), v2: true, detours };
	});
	if (grade.misconception && targets.length > 0) return `Misconception flagged (a Certain first claim was wrong). The next problem must be a self-explanation repair on ${targets.join(", ")} (selfExplanation: true).`;
	return null;
}

/** Wrap the base problem/conclude tools with the v2 schemas and effects. */
export function practiceV2Tools(
	ctx: PracticeV2Context,
	chatId: string,
	getChat: () => { messages: LhMessage[]; pedagogy?: PedagogyState } | null,
	base: { problem: AgentTool<any>; conclude: AgentTool<any> },
): { problem: AgentTool<any>; conclude: AgentTool<any> } {
	const problem: AgentTool<any> = {
		...base.problem,
		description: `${base.problem.description} Declare the retrieval tier; the tool enforces the ladder and any due self-explanation repair.`,
		parameters: practiceProblemInputV2,
		execute: async (toolCallId, input, signal, onUpdate) => {
			const record = getChat();
			const problems = record ? problemV2Problems(record.messages, record.pedagogy, input as { tier?: unknown; target?: string[]; selfExplanation?: boolean }) : [];
			if (problems.length > 0) return invalidInputResult("problem", problems);
			return base.problem.execute(toolCallId, input, signal, onUpdate);
		},
	};
	const conclude: AgentTool<any> = {
		...base.conclude,
		parameters: Type.Object({ ...(base.conclude.parameters as { properties: Record<string, never> }).properties, ...concludeFieldsV2 }),
		execute: async (toolCallId, input, signal, onUpdate) => {
			const record = getChat();
			const result = await base.conclude.execute(toolCallId, input, signal, onUpdate);
			if ((result as { isError?: boolean }).isError || !record) return result;
			const note = applyConcludeV2(ctx, chatId, record.messages, toolCallId, input as never);
			return note ? { ...result, content: [...result.content, { type: "text" as const, text: note }] } : result;
		},
	};
	return { problem, conclude };
}
