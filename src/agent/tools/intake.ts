/**
 * THE INTAKE TOOLS (pedagogy v2, owner 2026-11-27 — docs/pedagogy-upgrade-plan.md).
 *
 * v2's replacement for conversational probing. The model frames the goal,
 * curates sources and writes the hidden Candidate DAG; the SERVER runs the
 * graph binary search (core/frontier-search.ts): `next_probe` names the
 * node and probe kind, the v2 `probe` tool refuses any other node, and
 * `record_probe` applies the outcome with a verdict floor (a wrong pick is
 * always a Fail). When the frontier locks, the SessionBrief is compiled and
 * the handoff marker (which cuts the teacher's context) is queued — there
 * is no probe_done in v2.
 *
 * Session state lives in ChatRecord.pedagogy.intake, written immediately
 * through the store's updatePedagogy (never through the turn's messages).
 */

import { Type } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { invalidInputResult, questionResult, serverExecute } from "../tool-execute.ts";
import { probeQuizInputSchema, quizInputProblems } from "../../core/question-core.ts";
import { MASTERY_BARS, type IntakeState, type MasteryBar, type PedagogyState, type SessionBrief, type SourceKind } from "../../core/contracts/pedagogy.ts";
import type { ChatStore, GraphStore, MasteryStore, SourceCacheStore } from "../../core/ports.ts";
import type { CurationSearch } from "../../core/search.ts";
import type { SteerMessage } from "../../core/contracts.ts";
import { validateCandidateDag } from "../../core/candidate-dag.ts";
import { applyProbeOutcome, compileSessionBrief, formatSessionBrief, frontierLocked, initialKnowledge, probeKindFor, selectProbeNode } from "../../core/frontier-search.ts";
import { planningActionForNode } from "../../core/mastery-overlay.ts";
import { cachedQueryResults, formatNodeSources, mergeSources, renderResourcesMarkdown, sourcesForNode, type IncomingSource } from "../../core/source-cache.ts";
import { latestAnsweredProbe } from "../../core/pedagogy-transcript.ts";
import { hasUnresolvedQuestion, newBriefHandoffMessage } from "../../core/native-messages.ts";

export interface IntakeToolContext {
	chatId: string;
	chatStore: ChatStore;
	sourceCache: SourceCacheStore;
	mastery: MasteryStore;
	/** The live Exa curation search, read fresh per call (null = no Exa key). */
	curationSearch: () => CurationSearch | null;
	/** Graph reader for proposition-id validation (absent = unchecked). */
	graphStore?: Pick<GraphStore, "readNodes">;
	/** Queue the handoff steer (the wake pipeline). */
	deliver: (steer: SteerMessage) => void;
	now?: () => Date;
}

const RESULTS_PER_QUERY = 5;

function intakeOf(state: PedagogyState | undefined): IntakeState {
	return state?.intake ?? { transferAnchors: [], states: {}, probes: [] };
}

function readIntake(ctx: IntakeToolContext): IntakeState {
	return intakeOf(ctx.chatStore.getChat(ctx.chatId)?.pedagogy);
}

function writeIntake(ctx: IntakeToolContext, update: (intake: IntakeState) => IntakeState): IntakeState {
	let out = readIntake(ctx);
	ctx.chatStore.updatePedagogy(ctx.chatId, (state) => {
		out = update(intakeOf(state));
		return { ...(state ?? { v2: true }), v2: true, intake: out };
	});
	return out;
}

// ─── frame_goal ──────────────────────────────────────────────────────────────

const frameGoalInput = Type.Object({
	goal: Type.String({ minLength: 1, description: "The learner's goal, stated concretely in one or two sentences." }),
	masteryBar: Type.Union(MASTERY_BARS.map((b) => Type.Literal(b)), { description: "How deep the learner wants to hold the goal: Intuition, Applied or Rigorous (bare word)." }),
	transferAnchors: Type.Array(
		Type.Object({ domain: Type.String({ minLength: 1 }), note: Type.Optional(Type.String()) }),
		{ description: "Adjacent domains the learner already knows well (may be empty)." },
	),
});

// ─── curate_sources ──────────────────────────────────────────────────────────

const curateInput = Type.Object({
	queries: Type.Array(
		Type.Object({
			query: Type.String({ minLength: 1 }),
			kind: Type.Union([Type.Literal("primary"), Type.Literal("pitfall")], { description: "primary = documentation, papers, textbooks; pitfall = misconceptions, pitfalls, contrasting cases." }),
		}),
		{ minItems: 1, maxItems: 8, description: "Targeted web searches (1–8)." },
	),
});

// ─── propose_candidate_dag ───────────────────────────────────────────────────

const dagInput = Type.Object({
	goal: Type.String({ description: "The id of the goal node (the sink every node leads to)." }),
	nodes: Type.Array(
		Type.Object({
			id: Type.String({ description: "Permanent lowercase slug (a-z, 0-9, hyphens/underscores)." }),
			title: Type.String(),
			summary: Type.Optional(Type.String()),
			milestone: Type.Optional(Type.Boolean()),
			contrastCase: Type.Optional(Type.String({ description: "Required on milestones: the confusable idea or wrong model this node is defined against." })),
			sourceIds: Type.Optional(Type.Array(Type.String(), { description: "Curated source ids (s1, …) grounding this node." })),
			propositionIds: Type.Optional(Type.Array(Type.String(), { description: "Knowledge-map proposition ids (n_…) this node corresponds to." })),
		}),
		{ description: "10–15 nodes." },
	),
	edges: Type.Array(Type.Object({ from: Type.String(), to: Type.String() }), { description: "from must be understood before to." }),
});

// ─── record_probe ────────────────────────────────────────────────────────────

const recordInput = Type.Object({
	outcome: Type.Union([Type.Literal("Pass"), Type.Literal("Fail")], { description: "Pass or Fail (bare word)." }),
	misconception: Type.Optional(Type.String({ description: "The misconception the answer revealed, in one sentence." })),
});

/** The v2 probe question: the probe quiz + the node the server selected. */
export const intakeProbeInput = Type.Object({
	nodeId: Type.String({ description: "REQUIRED — the node id next_probe selected. Any other node is refused." }),
	kind: Type.Union([Type.Literal("TwoTier"), Type.Literal("Prediction"), Type.Literal("SpotTheFlaw")], { description: "REQUIRED — the probe kind next_probe fixed (bare word). TwoTier makes the learner's one-sentence why required." }),
	...probeQuizInputSchema.properties,
});

function conclude(ctx: IntakeToolContext, intake: IntakeState): { intake: IntakeState; brief: SessionBrief } {
	const cache = ctx.sourceCache.read(ctx.chatId);
	const brief = compileSessionBrief(intake, cache.sources.map((s) => s.id));
	const next = writeIntake(ctx, (current) => ({ ...current, brief, pending: undefined }));
	try {
		ctx.deliver(newBriefHandoffMessage(ctx.chatId, brief, formatSessionBrief(brief)));
	} catch (error) {
		console.error(`[chat ${ctx.chatId}] intake handoff queueing failed:`, error);
	}
	return { intake: next, brief };
}

function briefSummary(brief: SessionBrief) {
	return {
		held: brief.held.map((n) => n.id),
		likelyHeld: brief.likelyHeld.map((n) => n.id),
		missing: brief.missing.map((n) => n.id),
		blocked: brief.blocked.map((n) => n.id),
		untested: brief.untested.map((n) => n.id),
	};
}

export function intakeTools(ctx: IntakeToolContext): Record<string, AgentTool<any>> {
	const now = () => (ctx.now ? ctx.now() : new Date());
	return {
		frame_goal: {
			name: "frame_goal",
			label: "frame_goal",
			description: "Record the framed goal: the goal itself, the learner's mastery bar and their transfer anchors. Re-callable until the candidate DAG exists.",
			parameters: frameGoalInput,
			execute: serverExecute("frame_goal", frameGoalInput, async (input) => {
				if (readIntake(ctx).dag) return { ok: false, error: "The candidate DAG already exists — the goal is fixed." };
				writeIntake(ctx, (i) => ({ ...i, goal: input.goal.trim(), masteryBar: input.masteryBar as MasteryBar, transferAnchors: input.transferAnchors.map((a) => ({ domain: a.domain.trim(), ...(a.note?.trim() ? { note: a.note.trim() } : {}) })) }));
				return { ok: true, next: "Call curate_sources." };
			}),
		},
		curate_sources: {
			name: "curate_sources",
			label: "curate_sources",
			description: "Search the web (Exa) for primary sources and pitfalls/contrasting cases for the goal; results are cached for the session and listed with ids (s1, …) for the candidate DAG and the teacher's citations.",
			parameters: curateInput,
			execute: serverExecute("curate_sources", curateInput, async (input) => {
				const intake = readIntake(ctx);
				if (!intake.goal) return { ok: false, error: "Frame the goal with frame_goal first." };
				const search = ctx.curationSearch();
				if (!search) {
					writeIntake(ctx, (i) => ({ ...i, curated: true }));
					return { ok: true, available: false, note: "Curation is unavailable (no Exa API key). Continue ungrounded: the candidate DAG carries no source ids, and the teacher marks factual claims [unverified]." };
				}
				const at = now();
				let cache = ctx.sourceCache.read(ctx.chatId);
				const failures: string[] = [];
				const incoming: IncomingSource[] = [];
				for (const q of input.queries) {
					if (cachedQueryResults(cache, q.query, at)) continue;
					try {
						for (const hit of await search(q.query, RESULTS_PER_QUERY)) incoming.push({ ...hit, kind: q.kind as SourceKind, query: q.query });
					} catch (error) {
						failures.push(`${q.query}: ${error instanceof Error ? error.message : "search failed"}`);
					}
				}
				({ cache } = mergeSources(cache, incoming, at));
				ctx.sourceCache.write(ctx.chatId, cache, renderResourcesMarkdown(cache, intake.goal ? `Resources — ${intake.goal}` : "Resources"));
				writeIntake(ctx, (i) => ({ ...i, curated: true }));
				return {
					ok: true,
					available: true,
					sources: cache.sources.map((s) => ({ id: s.id, kind: s.kind, title: s.title, highlight: s.highlights[0]?.slice(0, 240) ?? "" })),
					...(failures.length ? { failures } : {}),
					next: "Write the candidate DAG with propose_candidate_dag.",
				};
			}),
		},
		propose_candidate_dag: {
			name: "propose_candidate_dag",
			label: "propose_candidate_dag",
			description: "Submit the hidden candidate DAG (10–15 nodes leading to one goal node). Repairs cycles, dangling edges and unreachable nodes and reports them; refuses what it cannot repair. Re-callable until the first probe is recorded.",
			parameters: dagInput,
			execute: serverExecute("propose_candidate_dag", dagInput, async (input) => {
				const intake = readIntake(ctx);
				if (!intake.goal) return { ok: false, error: "Frame the goal with frame_goal first." };
				if (!intake.curated) return { ok: false, error: "Call curate_sources first." };
				if (intake.probes.length > 0) return { ok: false, error: "Probing has started — the candidate DAG is fixed." };
				const sourceIds = new Set(ctx.sourceCache.read(ctx.chatId).sources.map((s) => s.id));
				const propositions = ctx.graphStore ? new Set(ctx.graphStore.readNodes().map((n) => n.id)) : undefined;
				const result = validateCandidateDag(input, { knownSourceIds: sourceIds, ...(propositions ? { knownPropositionIds: propositions } : {}) });
				if (!result.ok) return { ok: false, error: result.problems.join("\n") };
				// Planning-time pruning from the mastery overlay (owner thresholds).
				const overlay = ctx.mastery.read();
				const at = now();
				let states = initialKnowledge(result.dag);
				const overlayHeld: string[] = [];
				const warmups: string[] = [];
				for (const node of result.dag.nodes) {
					const action = planningActionForNode(node.propositionIds, overlay, at);
					if (action === "prune") overlayHeld.push(node.id);
					else if (action === "warmup") warmups.push(node.id);
				}
				for (const id of overlayHeld) states = applyProbeOutcome(result.dag, states, id, "Pass");
				const next = writeIntake(ctx, (i) => ({ ...i, dag: result.dag, states, overlayHeld, warmups, pending: undefined }));
				if (frontierLocked(result.dag, next.states, 0)) {
					const { brief } = conclude(ctx, next);
					return { ok: true, briefed: true, repairs: result.repairs, brief: briefSummary(brief), next: "The mastery record already covers every node — the brief is compiled. Say one closing sentence and end your turn." };
				}
				return { ok: true, nodes: result.dag.nodes.length, repairs: result.repairs, masteryRecord: { pruned: overlayHeld, warmup: warmups }, next: "Call next_probe." };
			}),
		},
		next_probe: {
			name: "next_probe",
			label: "next_probe",
			description: "Ask the server which node to probe next and with which probe kind (TwoTier, Prediction or SpotTheFlaw). When the knowledge frontier is locked it compiles the session brief and hands off to the teacher instead.",
			parameters: Type.Object({}),
			execute: serverExecute("next_probe", Type.Object({}), async () => {
				const intake = readIntake(ctx);
				if (intake.brief) return { ok: false, error: "The intake is concluded — the teacher takes over." };
				const dag = intake.dag;
				if (!dag) return { ok: false, error: "Submit the candidate DAG with propose_candidate_dag first." };
				if (frontierLocked(dag, intake.states, intake.probes.length)) {
					const { brief } = conclude(ctx, intake);
					return { ok: true, briefed: true, brief: briefSummary(brief), next: "The knowledge frontier is locked and the brief is compiled. Say one closing sentence and end your turn." };
				}
				const nodeId = intake.pending?.nodeId ?? selectProbeNode(dag, intake.states);
				if (!nodeId) return { ok: false, error: "No unknown node remains." };
				const kind = intake.pending?.kind ?? probeKindFor(dag, intake.states, nodeId);
				if (!intake.pending) writeIntake(ctx, (i) => ({ ...i, pending: { nodeId, kind } }));
				const node = dag.nodes.find((n) => n.id === nodeId)!;
				const cache = ctx.sourceCache.read(ctx.chatId);
				return {
					ok: true,
					nodeId,
					kind,
					title: node.title,
					...(node.summary ? { summary: node.summary } : {}),
					...(node.contrastCase ? { contrastCase: node.contrastCase } : {}),
					sources: formatNodeSources(node, sourcesForNode(cache, node.sourceIds), 2),
					probesSoFar: intake.probes.length,
					next: `Pose exactly one probe on "${nodeId}" (kind ${kind}) with the probe tool, then end your turn.`,
				};
			}),
		},
		record_probe: {
			name: "record_probe",
			label: "record_probe",
			description: "Record the outcome of the answered probe on the selected node: Pass or Fail, plus the misconception it revealed. A wrong pick is always recorded as Fail. Concludes the intake when the frontier locks.",
			parameters: recordInput,
			execute: serverExecute("record_probe", recordInput, async (input) => {
				const record = ctx.chatStore.getChat(ctx.chatId);
				const intake = intakeOf(record?.pedagogy);
				if (!record || !intake.dag) return { ok: false, error: "No candidate DAG yet." };
				const pending = intake.pending;
				if (!pending) return { ok: false, error: "No probe is pending — call next_probe." };
				const answered = latestAnsweredProbe(record.messages);
				if (!answered || answered.call.input.nodeId !== pending.nodeId || intake.probes.some((p) => p.callId === answered.call.id)) {
					return { ok: false, error: `The probe on "${pending.nodeId}" has not been answered yet.` };
				}
				const wrongPick = answered.answer.correct === false || answered.answer.dontKnow;
				const outcome = wrongPick ? "Fail" : input.outcome;
				const states = applyProbeOutcome(intake.dag, intake.states, pending.nodeId, outcome);
				const next = writeIntake(ctx, (i) => ({
					...i,
					states,
					pending: undefined,
					probes: [...i.probes, { nodeId: pending.nodeId, kind: pending.kind, outcome, ...(input.misconception?.trim() ? { misconception: input.misconception.trim() } : {}), callId: answered.call.id, at: now().toISOString() }],
				}));
				const overridden = outcome !== input.outcome ? " (the pick was wrong — recorded as Fail)" : "";
				if (frontierLocked(intake.dag, next.states, next.probes.length)) {
					const { brief } = conclude(ctx, next);
					return { ok: true, outcome, briefed: true, brief: briefSummary(brief), next: `Recorded ${outcome}${overridden}. The knowledge frontier is locked and the brief is compiled. Say one closing sentence and end your turn.` };
				}
				return { ok: true, outcome, next: `Recorded ${outcome}${overridden}. Call next_probe.` };
			}),
		},
		probe: {
			name: "probe",
			label: "probe",
			description:
				"Pose the intake probe on the node next_probe selected: a GRADED multiple-choice question (options, explanation written before correctAnswer, correctAnswer by option value; an 'I don't know' choice is added for you; the learner's optional thinking field carries the why). Ends the turn.",
			parameters: intakeProbeInput,
			executionMode: "sequential",
			execute: async (_toolCallId, input) => {
				const problems = [...quizInputProblems(input)];
				const record = ctx.chatStore.getChat(ctx.chatId);
				const pending = intakeOf(record?.pedagogy).pending;
				if (!pending) problems.push("No probe is pending — call next_probe first.");
				else if (input.nodeId !== pending.nodeId) problems.push(`The server selected "${pending.nodeId}" — probe that node, not "${input.nodeId}".`);
				else if (input.kind !== pending.kind) problems.push(`The server fixed the probe kind ${pending.kind} for "${pending.nodeId}", not ${input.kind}.`);
				if (record && hasUnresolvedQuestion(record.messages)) problems.push("A question is still open.");
				if (problems.length > 0) return invalidInputResult("probe", problems);
				return questionResult();
			},
		},
	};
}
