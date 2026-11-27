/**
 * THE TEACHER'S PEDAGOGY v2 TOOLS (owner 2026-11-27 — docs/pedagogy-upgrade-plan.md).
 *
 * Registered only on sessions stamped v2:
 *  - attempt         — Productive Failure: a free-text, ungraded attempt on
 *                      a concrete problem before the canonical rule (≤ 2 per
 *                      node). A `check` on a milestone is refused until one
 *                      has been answered (questionGate).
 *  - worked_example  — steps committed up front; the dock unlocks step N+1
 *                      after a one-sentence "why" for step N; every why
 *                      returns as the result.
 *  - detour_start/end — the deterministic DetourStack: insert prerequisite X
 *                      before B, lock teaching questions to X, pop only after
 *                      a correct check on X posed after the push.
 *  - judge_recall    — the teacher's verdict on a free-recall check (detours
 *                      and the mastery overlay read it).
 *  - plan_init (v2)  — the same map plus proposition links and milestones
 *                      (defaulting to the intake DAG's for shared ids).
 */

import { Type } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { invalidInputResult, questionResult, serverExecute } from "../tool-execute.ts";
import type { ChatStore, MasteryStore } from "../../core/ports.ts";
import type { PedagogyState, PlanTree } from "../../core/contracts.ts";
import { createTree, PlanTreeError } from "../../core/plan-tree.ts";
import { detourNodeLock, DetourError, popPrerequisite, pushPrerequisite, topDetour } from "../../core/detour-stack.ts";
import { attemptsOnNode, checkCorrect, checksOnNode, scanToolCalls, answerOf } from "../../core/pedagogy-transcript.ts";
import { hasUnresolvedQuestion } from "../../core/native-messages.ts";
import { applyToOverlay } from "../../core/mastery-overlay.ts";
import { teachingGrade } from "../../core/retrieval-ladder.ts";

export const MAX_ATTEMPTS_PER_NODE = 2;
const SLUG_RE = /^[a-z0-9]+([_-][a-z0-9]+)*$/;

export interface TeacherV2Context {
	chatId: string;
	chatStore: ChatStore;
	mastery: MasteryStore;
	now?: () => Date;
}

function pedagogy(ctx: TeacherV2Context): PedagogyState {
	return ctx.chatStore.getChat(ctx.chatId)?.pedagogy ?? { v2: true };
}

function update(ctx: TeacherV2Context, fn: (state: PedagogyState) => PedagogyState): void {
	ctx.chatStore.updatePedagogy(ctx.chatId, (state) => fn(state ?? { v2: true }));
}

/** Plan-node milestones: the plan's own list, else the intake DAG's for
 *  shared ids. */
export function isMilestone(state: PedagogyState, nodeId: string): boolean {
	if (state.plan) return state.plan.milestones.includes(nodeId);
	return state.intake?.dag?.nodes.some((n) => n.id === nodeId && n.milestone) ?? false;
}

/** Proposition ids linked to a plan node (empty = unlinked). */
export function linkedPropositions(state: PedagogyState, nodeId: string): string[] {
	if (state.plan) return state.plan.links[nodeId] ?? [];
	return state.intake?.dag?.nodes.find((n) => n.id === nodeId)?.propositionIds ?? [];
}

/** The v2 gate the teach quiz/explain run after their own validation. */
export function questionGate(ctx: TeacherV2Context, input: { type?: unknown; nodeId?: unknown }): string | null {
	const state = pedagogy(ctx);
	const nodeId = typeof input.nodeId === "string" ? input.nodeId : "";
	const lock = detourNodeLock(state.detours);
	if (lock !== null && nodeId !== lock) {
		return `A detour is open on "${lock}" — every teaching question must be about "${lock}" until detour_end succeeds.`;
	}
	if (input.type === "check" && isMilestone(state, nodeId)) {
		const record = ctx.chatStore.getChat(ctx.chatId);
		const answered = record ? attemptsOnNode(record.messages, nodeId).some((a) => a.text !== null) : false;
		if (!answered) return `"${nodeId}" is a milestone: pose an attempt (Productive Failure) and let the learner answer it before any check.`;
	}
	return null;
}

const attemptInput = Type.Object({
	nodeId: Type.String({ description: "REQUIRED plan node id this attempt precedes." }),
	question: Type.String({ minLength: 1, description: "A concrete problem with intuitive contrasts; the canonical rule is withheld." }),
	details: Type.Optional(Type.String()),
});

const workedExampleInput = Type.Object({
	nodeId: Type.String({ description: "REQUIRED plan node id." }),
	title: Type.String({ minLength: 1 }),
	steps: Type.Array(Type.Object({ content: Type.String({ minLength: 1, description: "One step of the worked example (markdown + LaTeX)." }) }), { minItems: 2, maxItems: 8 }),
});

const detourStartInput = Type.Object({
	prerequisite: Type.Object({
		id: Type.String({ description: "Lowercase slug for the missing prerequisite X (a new or existing plan node)." }),
		title: Type.String({ minLength: 1 }),
	}),
	resume: Type.String({ description: "The plan node B being taught — resumed when the detour ends." }),
	propositionIds: Type.Optional(Type.Array(Type.String(), { description: "Knowledge-map proposition ids for X, if any." })),
});

const judgeInput = Type.Object({
	correct: Type.Boolean({ description: "Your verdict on the latest free-recall answer, graded against your commitment." }),
});

const planInitV2Input = Type.Object({
	mermaid: Type.String({ minLength: 1, description: "The plan map: a mermaid graph block (same rules as always)." }),
	links: Type.Optional(Type.Record(Type.String(), Type.Array(Type.String()), { description: "Plan node id → knowledge-map proposition ids. Defaults to the session brief's links for shared ids." })),
	milestones: Type.Optional(Type.Array(Type.String(), { description: "Plan node ids that are milestones (Productive Failure before their checks). Defaults to the brief's milestones for shared ids." })),
});

function nodeProblem(tree: PlanTree | undefined, nodeId: string): string | null {
	if (!tree) return "No plan map exists yet — call plan_init first.";
	return tree.nodes.some((n) => n.id === nodeId) ? null : `nodeId "${nodeId}" matches no node in this session's plan map.`;
}

export function teacherV2Tools(ctx: TeacherV2Context, basePlanInit: AgentTool<any> | undefined): Record<string, AgentTool<any>> {
	const now = () => (ctx.now ? ctx.now() : new Date());
	const tools: Record<string, AgentTool<any>> = {
		attempt: {
			name: "attempt",
			label: "attempt",
			description: "Pose a Productive Failure attempt before teaching a node: a concrete problem whose intuitive contrasts split mental models, canonical rule withheld. The learner answers in free text; it is not graded. At most two per node. Ends the turn.",
			parameters: attemptInput,
			executionMode: "sequential",
			execute: async (_id, input) => {
				const record = ctx.chatStore.getChat(ctx.chatId);
				const problems: string[] = [];
				const nodeIssue = nodeProblem(record?.tree, input.nodeId);
				if (nodeIssue) problems.push(nodeIssue);
				const lock = detourNodeLock(record?.pedagogy?.detours);
				if (lock !== null && input.nodeId !== lock) problems.push(`A detour is open on "${lock}".`);
				if (record && attemptsOnNode(record.messages, input.nodeId).length >= MAX_ATTEMPTS_PER_NODE) problems.push(`"${input.nodeId}" already has ${MAX_ATTEMPTS_PER_NODE} attempts — teach it now, contrasting them with the canonical concept.`);
				if (record && hasUnresolvedQuestion(record.messages)) problems.push("A question is still open.");
				if (problems.length) return invalidInputResult("attempt", problems);
				return questionResult();
			},
		},
		worked_example: {
			name: "worked_example",
			label: "worked_example",
			description: "Show a multi-step worked example with self-explanation gating: the learner sees one step at a time and must explain in one sentence why it works before the next unlocks. All explanations return as the result. Ends the turn.",
			parameters: workedExampleInput,
			executionMode: "sequential",
			execute: async (_id, input) => {
				const record = ctx.chatStore.getChat(ctx.chatId);
				const problems: string[] = [];
				const nodeIssue = nodeProblem(record?.tree, input.nodeId);
				if (nodeIssue) problems.push(nodeIssue);
				const lock = detourNodeLock(record?.pedagogy?.detours);
				if (lock !== null && input.nodeId !== lock) problems.push(`A detour is open on "${lock}".`);
				if (record && hasUnresolvedQuestion(record.messages)) problems.push("A question is still open.");
				if (problems.length) return invalidInputResult("worked_example", problems);
				return questionResult();
			},
		},
		detour_start: {
			name: "detour_start",
			label: "detour_start",
			description: "A missing prerequisite X surfaced while teaching B: insert X into the plan (X → B), pause B, and lock teaching questions to X until detour_end.",
			parameters: detourStartInput,
			execute: serverExecute("detour_start", detourStartInput, async (input, { toolCallId }) => {
				const record = ctx.chatStore.getChat(ctx.chatId);
				if (!record?.tree) return { ok: false, error: "No plan map exists yet — call plan_init first." };
				const x = input.prerequisite.id;
				if (!SLUG_RE.test(x)) return { ok: false, error: `"${x}" is not a lowercase slug.` };
				const resumeIssue = nodeProblem(record.tree, input.resume);
				if (resumeIssue) return { ok: false, error: resumeIssue };
				let tree: PlanTree;
				try {
					const nodes = record.tree.nodes.some((n) => n.id === x) ? record.tree.nodes : [...record.tree.nodes, { id: x, title: input.prerequisite.title.trim() }];
					const edges = record.tree.edges.some((e) => e.from === x && e.to === input.resume) ? record.tree.edges : [...record.tree.edges, { from: x, to: input.resume }];
					tree = { ...createTree(nodes, edges), version: record.tree.version + 1 };
				} catch (error) {
					if (error instanceof PlanTreeError) return { ok: false, error: error.message };
					throw error;
				}
				let detours;
				try {
					detours = pushPrerequisite(record.pedagogy?.detours, { kind: "prerequisite", resume: input.resume, node: x, pushedBy: toolCallId, pushedAt: now().toISOString() });
				} catch (error) {
					if (error instanceof DetourError) return { ok: false, error: error.message };
					throw error;
				}
				ctx.chatStore.saveTree(ctx.chatId, tree);
				update(ctx, (s) => ({
					...s,
					detours,
					...(s.plan ? { plan: { ...s.plan, links: { ...s.plan.links, ...(input.propositionIds?.length ? { [x]: input.propositionIds } : {}) } } } : {}),
				}));
				return { ok: true, tree, node: x, resume: input.resume, depth: detours.length, next: `Teach "${x}" one step at a time; every teaching question must target "${x}". After a correct check on "${x}", call detour_end.` };
			}),
		},
		detour_end: {
			name: "detour_end",
			label: "detour_end",
			description: "End the open detour once its prerequisite was verified by a correct check posed after detour_start; returns the node to resume.",
			parameters: Type.Object({}),
			execute: serverExecute("detour_end", Type.Object({}), async () => {
				const record = ctx.chatStore.getChat(ctx.chatId);
				const state = record?.pedagogy ?? { v2: true as const };
				const top = topDetour(state.detours);
				if (!record || top?.kind !== "prerequisite") return { ok: false, error: "No teaching detour is open." };
				const verdicts = state.recallVerdicts ?? {};
				const verified = checksOnNode(record.messages, top.node, top.pushedBy).some((c) => checkCorrect(c.call, c.answer, verdicts) === true);
				try {
					const { stack, frame } = popPrerequisite(state.detours, verified);
					update(ctx, (s) => ({ ...s, detours: stack }));
					return { ok: true, resume: frame.resume, next: `"${frame.node}" is verified. Resume "${frame.resume}" exactly where you left it.` };
				} catch (error) {
					if (error instanceof DetourError) return { ok: false, error: error.message };
					throw error;
				}
			}),
		},
		judge_recall: {
			name: "judge_recall",
			label: "judge_recall",
			description: "Record your verdict on the latest answered free-recall (explain) question, graded strictly against your commitment.",
			parameters: judgeInput,
			execute: serverExecute("judge_recall", judgeInput, async (input) => {
				const record = ctx.chatStore.getChat(ctx.chatId);
				if (!record) return { ok: false, error: "Chat not found." };
				const verdicts = record.pedagogy?.recallVerdicts ?? {};
				const calls = scanToolCalls(record.messages, ["explain"]).filter((c) => answerOf(c) !== null);
				const target = calls.at(-1);
				if (!target) return { ok: false, error: "No answered free-recall question to judge." };
				if (verdicts[target.id] !== undefined) return { ok: false, error: "The latest free-recall answer is already judged." };
				update(ctx, (s) => ({ ...s, recallVerdicts: { ...(s.recallVerdicts ?? {}), [target.id]: input.correct } }));
				const nodeId = typeof target.input.nodeId === "string" ? target.input.nodeId : "";
				const linked = target.input.type === "check" ? linkedPropositions(pedagogy(ctx), nodeId) : [];
				if (linked.length > 0) {
					const grade = teachingGrade(input.correct, "explain");
					const at = now();
					ctx.mastery.update((overlay) => applyToOverlay(overlay, linked.map((id) => ({ id, event: { grade: grade.grade, creditedTier: grade.creditedTier, source: "Taught" as const, at } }))));
				}
				return { ok: true, judged: target.id, correct: input.correct };
			}),
		},
	};
	if (basePlanInit) {
		tools.plan_init = {
			...basePlanInit,
			description: `${basePlanInit.description} Optional: \`links\` (plan node id → knowledge-map proposition ids) and \`milestones\` (node ids); both default to the session brief's for shared ids.`,
			parameters: planInitV2Input,
			execute: async (toolCallId, input: { mermaid: string; links?: Record<string, string[]>; milestones?: string[] }, signal, onUpdate) => {
				const result = await basePlanInit.execute(toolCallId, { mermaid: input.mermaid }, signal, onUpdate);
				const details = result.details as { ok?: boolean; tree?: PlanTree } | null;
				if (details?.ok && details.tree) {
					const tree = details.tree;
					update(ctx, (s) => {
						const dag = s.intake?.dag;
						const ids = tree.nodes.map((n) => n.id);
						const links: Record<string, string[]> = {};
						for (const id of ids) {
							const ls = input.links?.[id] ?? dag?.nodes.find((n) => n.id === id)?.propositionIds ?? [];
							if (ls.length) links[id] = [...new Set(ls)];
						}
						const milestones = (input.milestones ?? dag?.nodes.filter((n) => n.milestone).map((n) => n.id) ?? []).filter((id) => ids.includes(id));
						// A rewrite may drop an open detour's node: drop those frames.
						const detours = (s.detours ?? []).filter((f) => f.kind !== "prerequisite" || (ids.includes(f.node) && ids.includes(f.resume)));
						return { ...s, plan: { links, milestones }, detours };
					});
				}
				return result;
			},
		};
	}
	return tools;
}
