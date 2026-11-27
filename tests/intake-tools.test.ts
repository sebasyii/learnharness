/**
 * Pedagogy v2 intake tools against the real chat store with fake source,
 * mastery and search ports (no network): framing, curation, the candidate
 * DAG, server-selected probes with the verdict floor, the compiled brief,
 * the handoff seam and the teacher's context cut.
 */

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import { intakeTools, type IntakeToolContext } from "../src/agent/tools/intake.ts";
import type { MasteryOverlay, SourceCache, SteerMessage } from "../src/core/contracts.ts";
import type { CurationHit } from "../src/core/search.ts";
import { hasProbeDone, toLlmMessages, type LhMessage } from "../src/core/native-messages.ts";
import { phaseAt3Lh } from "../src/core/phases.ts";
import { chatStore } from "../src/store/chats.ts";
import { PATHS } from "../config.ts";

const created: string[] = [];
after(() => {
	for (const id of created) fs.rmSync(path.join(PATHS.chats, `${id}.json`), { force: true });
});

function newV2Chat(): string {
	const chat = chatStore.createChat("Intake test");
	created.push(chat.id);
	chatStore.updatePedagogy(chat.id, () => ({ v2: true }));
	return chat.id;
}

function harness(overrides: Partial<IntakeToolContext> = {}) {
	const chatId = newV2Chat();
	let cache: SourceCache = { version: 1, sources: [] };
	let overlay: MasteryOverlay = { version: 1, entries: {} };
	const delivered: SteerMessage[] = [];
	const queries: string[] = [];
	const ctx: IntakeToolContext = {
		chatId,
		chatStore,
		sourceCache: { read: () => cache, write: (_id, next) => { cache = next; }, delete: () => {} },
		mastery: { read: () => overlay, update: (fn) => (overlay = fn(overlay)) },
		curationSearch: () => async (query: string): Promise<CurationHit[]> => {
			queries.push(query);
			return [{ title: `About ${query}`, url: `https://example.org/${encodeURIComponent(query)}`, highlights: [`${query} highlight`] }];
		},
		deliver: (s) => delivered.push(s),
		now: () => new Date("2026-03-01T00:00:00Z"),
		...overrides,
	};
	const tools = intakeTools(ctx);
	const run = async (name: string, input: unknown = {}) => {
		const result = await tools[name]!.execute(`call_${name}_${Math.random()}`, input as never);
		return result.details as Record<string, unknown>;
	};
	return { chatId, ctx, tools, run, delivered, queries, setOverlay: (o: MasteryOverlay) => (overlay = o), cache: () => cache };
}

/** A chain n0 → … → n9 (goal n9), n5 a milestone. */
function dagInput(propositionIds: Record<string, string[]> = {}) {
	return {
		goal: "n9",
		nodes: Array.from({ length: 10 }, (_, i) => ({ id: `n${i}`, title: `Node ${i}`, sourceIds: ["s1"], propositionIds: propositionIds[`n${i}`] ?? [], ...(i === 5 ? { milestone: true, contrastCase: "the naive model" } : {}) })),
		edges: Array.from({ length: 9 }, (_, i) => ({ from: `n${i}`, to: `n${i + 1}` })),
	};
}

let seq = 0;
/** Append a posed+answered probe on `nodeId` to the record. */
function answerProbe(chatId: string, nodeId: string, correct: boolean): void {
	const callId = `probe_${++seq}`;
	const record = chatStore.getChat(chatId)!;
	const messages: LhMessage[] = [
		...record.messages,
		{ id: `a_${seq}`, role: "assistant", content: [{ type: "toolCall", id: callId, name: "probe", arguments: { nodeId, kind: "TwoTier", question: "Q", options: [{ label: "A", value: "a" }, { label: "B", value: "b" }], explanation: "E", correctAnswer: "a" } }], api: "openai-completions", provider: "x", model: "x", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, stopReason: "toolUse", timestamp: 1 } as never,
		{ id: `r_${seq}`, role: "toolResult", toolCallId: callId, toolName: "probe", content: [{ type: "text", text: "{}" }], details: { kind: "quiz", tool: "probe", questionText: "Q", dontKnow: false, answers: [], correct, answeredAt: "t" }, isError: false, timestamp: 2 } as never,
	];
	chatStore.saveMessages(chatId, messages);
}

describe("intake tools", () => {
	it("enforces the step order: frame → curate → DAG → probes", async () => {
		const h = harness();
		assert.match(String((await h.run("curate_sources", { queries: [{ query: "x", kind: "primary" }] })).error), /frame_goal/);
		assert.equal((await h.run("frame_goal", { goal: "Understand backprop", masteryBar: "Applied", transferAnchors: [{ domain: "cooking" }] })).ok, true);
		assert.match(String((await h.run("propose_candidate_dag", dagInput())).error), /curate_sources/);
		assert.match(String((await h.run("next_probe")).error), /propose_candidate_dag/);
	});

	it("curates sources, caches them per query, and validates DAG source ids", async () => {
		const h = harness();
		await h.run("frame_goal", { goal: "G", masteryBar: "Intuition", transferAnchors: [] });
		const curated = await h.run("curate_sources", { queries: [{ query: "backprop docs", kind: "primary" }, { query: "backprop pitfalls", kind: "pitfall" }] });
		assert.equal(curated.available, true);
		assert.deepEqual((curated.sources as Array<{ id: string; kind: string }>).map((s) => [s.id, s.kind]), [["s1", "primary"], ["s2", "pitfall"]]);
		await h.run("curate_sources", { queries: [{ query: "backprop docs", kind: "primary" }] });
		assert.deepEqual(h.queries, ["backprop docs", "backprop pitfalls"], "a fresh cached query is not searched again");
		const input = dagInput();
		input.nodes[0]!.sourceIds = ["s1", "s99"];
		const proposed = await h.run("propose_candidate_dag", input);
		assert.equal(proposed.ok, true);
		assert.match((proposed.repairs as string[]).join(" "), /s99/);
	});

	it("skips curation honestly without an Exa key", async () => {
		const h = harness({ curationSearch: () => null });
		await h.run("frame_goal", { goal: "G", masteryBar: "Rigorous", transferAnchors: [] });
		const r = await h.run("curate_sources", { queries: [{ query: "q", kind: "primary" }] });
		assert.equal(r.available, false);
		assert.equal((await h.run("propose_candidate_dag", dagInput())).ok, true);
	});

	it("runs the server-driven search with the verdict floor and hands off with a brief", async () => {
		const h = harness();
		await h.run("frame_goal", { goal: "Understand node 9", masteryBar: "Applied", transferAnchors: [{ domain: "plumbing" }] });
		await h.run("curate_sources", { queries: [{ query: "q", kind: "primary" }] });
		await h.run("propose_candidate_dag", dagInput());

		const first = await h.run("next_probe");
		assert.equal(first.nodeId, "n4"); // the most balanced split of a 10-chain
		assert.equal(first.kind, "TwoTier");
		assert.match(String(first.sources), /s1/);
		assert.equal((await h.run("next_probe")).nodeId, "n4", "the pending probe is stable");

		// The probe tool refuses any other node.
		const wrong = await h.tools.probe!.execute("p", { nodeId: "n2", kind: "TwoTier", question: "Q", options: [{ label: "A", value: "a" }, { label: "B", value: "b" }], explanation: "E", correctAnswer: "a" } as never);
		assert.match((wrong.content[0] as { text: string }).text, /server selected "n4"/);

		assert.match(String((await h.run("record_probe", { outcome: "Pass" })).error), /not been answered/);
		answerProbe(h.chatId, "n4", false);
		const floored = await h.run("record_probe", { outcome: "Pass", misconception: "confuses n3 with n4" });
		assert.equal(floored.outcome, "Fail", "a wrong pick is always a Fail");

		// n4 failed → n5..n9 Blocked; remaining Unknown: n0..n3.
		const second = await h.run("next_probe");
		assert.equal(second.nodeId, "n1");
		answerProbe(h.chatId, "n1", true);
		await h.run("record_probe", { outcome: "Pass" });
		const third = await h.run("next_probe");
		assert.equal(third.nodeId, "n2");
		answerProbe(h.chatId, "n2", true);
		await h.run("record_probe", { outcome: "Pass" });
		assert.equal((await h.run("next_probe")).nodeId, "n3");
		answerProbe(h.chatId, "n3", true);
		const last = await h.run("record_probe", { outcome: "Pass" });
		assert.equal(last.briefed, true);

		const intake = chatStore.getChat(h.chatId)!.pedagogy!.intake!;
		assert.deepEqual(intake.brief!.missing.map((n) => n.id), ["n4"]);
		assert.deepEqual(intake.brief!.likelyHeld.map((n) => n.id), ["n0"]);
		assert.deepEqual(intake.brief!.misconceptions, [{ nodeId: "n4", text: "confuses n3 with n4" }]);
		assert.equal(h.delivered.length, 1);
		const handoff = h.delivered[0]!;
		assert.equal(handoff.customType, "probe-handoff");
		assert.equal(handoff.id, `steer_probe_${h.chatId}`);
		assert.match(handoff.content, /^\[Session brief\]/);
		assert.match(handoff.content, /call plan_init/);

		// The briefed result is the teacher seam; the handoff cuts the context.
		const record = chatStore.getChat(h.chatId)!;
		const resultMessage = { id: "brief_result", role: "toolResult", toolCallId: "rp_final", toolName: "record_probe", content: [{ type: "text", text: "{}" }], details: { ok: true, briefed: true }, isError: false, timestamp: 3 } as never;
		const callMessage = { id: "brief_call", role: "assistant", content: [{ type: "toolCall", id: "rp_final", name: "record_probe", arguments: { outcome: "Pass" } }], api: "x", provider: "x", model: "x", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, stopReason: "toolUse", timestamp: 3 } as never;
		const messages: LhMessage[] = [...record.messages, callMessage, resultMessage, { ...handoff, id: handoff.id } as LhMessage];
		assert.equal(hasProbeDone(record.messages), false);
		assert.equal(hasProbeDone(messages), true);
		assert.equal(phaseAt3Lh(messages), "plan");
		const wire = toLlmMessages(messages);
		assert.equal(wire.length, 1, "the teacher sees only the brief");
		assert.match(JSON.stringify(wire[0]), /Session brief/);
	});

	it("prunes from the mastery overlay and concludes immediately when it covers everything", async () => {
		const h = harness();
		const strong = { fsrs: { difficulty: 5, stability: 1000, retrievability: 1, lastReviewed: "2026-02-28T00:00:00Z", reps: 3, lapses: 0 }, highestRetrievalTier: "FreeRecall" as const, sources: ["Practiced" as const] };
		h.setOverlay({ version: 1, entries: { n_goal: strong, n_mid: { ...strong, highestRetrievalTier: "CuedRecall" } } });
		await h.run("frame_goal", { goal: "G", masteryBar: "Applied", transferAnchors: [] });
		await h.run("curate_sources", { queries: [{ query: "q", kind: "primary" }] });
		const partial = await h.run("propose_candidate_dag", dagInput({ n5: ["n_mid"], n9: [] }));
		assert.deepEqual(partial.masteryRecord, { pruned: [], warmup: ["n5"] });

		const h2 = harness();
		h2.setOverlay({ version: 1, entries: { n_goal: strong } });
		await h2.run("frame_goal", { goal: "G", masteryBar: "Applied", transferAnchors: [] });
		await h2.run("curate_sources", { queries: [{ query: "q", kind: "primary" }] });
		const all = await h2.run("propose_candidate_dag", dagInput({ n9: ["n_goal"] }));
		assert.equal(all.briefed, true, "a pruned goal makes every ancestor likely held");
		assert.equal(h2.delivered.length, 1);
	});
});
