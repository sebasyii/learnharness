/**
 * Pedagogy v2 teaching: Productive Failure gate, attempts cap, worked
 * examples, the DetourStack tools, judge_recall, link-aware plan_init and
 * the server turn hook (overlay writes, attempts / node-sources markers,
 * plan feedback). Real chat store, fake overlay/source ports, no network.
 */

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import { createTeacherTools } from "../src/agent/tools.ts";
import { questionGate, teacherV2Tools } from "../src/agent/tools/teacher-v2.ts";
import { pedagogyTurnAppends } from "../src/server/pedagogy.ts";
import type { MasteryOverlay, PedagogyState, PlanTree, SourceCache } from "../src/core/contracts.ts";
import type { LhMarkerMessage, LhMessage } from "../src/core/native-messages.ts";
import { inputAppends } from "../src/core/input-events.ts";
import { chatStore } from "../src/store/chats.ts";
import { PATHS } from "../config.ts";

const created: string[] = [];
after(() => {
	for (const id of created) fs.rmSync(path.join(PATHS.chats, `${id}.json`), { force: true });
});

let overlay: MasteryOverlay;
let cache: SourceCache;
const mastery = { read: () => overlay, update: (fn: (o: MasteryOverlay) => MasteryOverlay) => (overlay = fn(overlay)) };
beforeEach(() => {
	overlay = { version: 1, entries: {} };
	cache = { version: 1, sources: [{ id: "s1", url: "https://x.example", title: "X docs", highlights: ["X is defined as…"], kind: "primary", query: "x", fetchedAt: "2026-01-01T00:00:00Z" }] };
});

const TREE: PlanTree = { nodes: [{ id: "a", title: "A" }, { id: "m", title: "Milestone" }, { id: "g", title: "Goal" }], edges: [{ from: "a", to: "m" }, { from: "m", to: "g" }], version: 1 };

function v2Chat(state: Partial<PedagogyState> = {}): string {
	const chat = chatStore.createChat("Teacher v2 test");
	created.push(chat.id);
	chatStore.saveTree(chat.id, TREE);
	chatStore.updatePedagogy(chat.id, () => ({ v2: true, plan: { links: { m: ["n_m"], a: ["n_a"] }, milestones: ["m"] }, intake: { transferAnchors: [], states: {}, probes: [], dag: { goal: "g", edges: [], nodes: [{ id: "m", title: "Milestone", milestone: true, contrastCase: "c", sourceIds: ["s1"], propositionIds: ["n_m"] }] } }, ...state }));
	// A probe_done-equivalent seam so the hook sees a teaching session.
	append(chat.id, call("probe_done", { assessment: { strands: [{ strand: "s", assessment: "a" }] } }, "pd"), { id: "pd_r", role: "toolResult", toolCallId: "pd", toolName: "probe_done", content: [{ type: "text", text: "ok" }], details: { ok: true }, isError: false, timestamp: 1 } as never);
	return chat.id;
}

let seq = 0;
function call(name: string, args: unknown, id = `c${++seq}`): LhMessage {
	return { id: `m_${id}`, role: "assistant", content: [{ type: "toolCall", id, name, arguments: args }], api: "x", provider: "x", model: "x", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, stopReason: "toolUse", timestamp: 1 } as never;
}
function answer(callId: string, tool: string, fields: Record<string, unknown>): LhMessage {
	return { id: `r_${callId}`, role: "toolResult", toolCallId: callId, toolName: tool, content: [{ type: "text", text: "{}" }], details: { kind: "ask", questionText: "Q", dontKnow: false, answers: [], answeredAt: "t", ...fields }, isError: false, timestamp: 2 } as never;
}
function append(chatId: string, ...messages: LhMessage[]): void {
	chatStore.saveMessages(chatId, [...chatStore.getChat(chatId)!.messages, ...messages]);
}
const ctxFor = (chatId: string) => ({ chatId, chatStore, mastery, now: () => new Date("2026-03-01T00:00:00Z") });
const QUIZ = { question: "Q", options: [{ label: "A", value: "a" }, { label: "B", value: "b" }], explanation: "E", correctAnswer: "a" };

function tools(chatId: string) {
	return createTeacherTools({ chatId, chatStore, jobStore: {} as never, spawn: () => {}, v2: ctxFor(chatId) });
}
async function text(result: Promise<{ content: Array<{ type: string; text?: string }> }>): Promise<string> {
	return ((await result).content[0] as { text: string }).text;
}
async function details(result: Promise<{ details: unknown }>): Promise<Record<string, unknown>> {
	return (await result).details as Record<string, unknown>;
}

describe("Productive Failure", () => {
	it("refuses a check on a milestone until an attempt is answered; predictions are free", async () => {
		const chatId = v2Chat();
		const t = tools(chatId);
		assert.match(await text(t.quiz!.execute("q1", { type: "check", nodeId: "m", ...QUIZ } as never)), /milestone: pose an attempt/);
		assert.match(await text(t.quiz!.execute("q2", { type: "predict", nodeId: "m", ...QUIZ } as never)), /Question posed/);
		assert.match(await text(t.quiz!.execute("q3", { type: "check", nodeId: "a", ...QUIZ } as never)), /Question posed/);
		append(chatId, call("attempt", { nodeId: "m", question: "Try it" }, "att1"), answer("att1", "attempt", { text: "my guess" }));
		assert.equal(questionGate(ctxFor(chatId), { type: "check", nodeId: "m" }), null);
	});

	it("caps attempts at two per node", async () => {
		const chatId = v2Chat();
		append(chatId, call("attempt", { nodeId: "m", question: "1" }, "x1"), answer("x1", "attempt", { text: "a" }), call("attempt", { nodeId: "m", question: "2" }, "x2"), answer("x2", "attempt", { text: "b" }));
		assert.match(await text(tools(chatId).attempt!.execute("x3", { nodeId: "m", question: "3" } as never)), /already has 2 attempts/);
	});

	it("validates worked examples against the plan", async () => {
		const chatId = v2Chat();
		const t = tools(chatId);
		assert.match(await text(t.worked_example!.execute("w1", { nodeId: "zz", title: "T", steps: [{ content: "1" }, { content: "2" }] } as never)), /matches no node/);
		assert.match(await text(t.worked_example!.execute("w2", { nodeId: "a", title: "T", steps: [{ content: "1" }, { content: "2" }] } as never)), /Question posed/);
	});
});

describe("DetourStack tools", () => {
	it("inserts X before B, locks questions to X, and pops only after a correct check on X", async () => {
		const chatId = v2Chat();
		const t = tools(chatId);
		const started = await details(t.detour_start!.execute("ds1", { prerequisite: { id: "x", title: "Prereq X" }, resume: "g" } as never));
		assert.equal(started.ok, true);
		const tree = chatStore.getChat(chatId)!.tree!;
		assert.ok(tree.nodes.some((n) => n.id === "x"));
		assert.ok(tree.edges.some((e) => e.from === "x" && e.to === "g"));
		append(chatId, call("detour_start", { prerequisite: { id: "x", title: "Prereq X" }, resume: "g" }, "ds1"), { id: "r_ds1", role: "toolResult", toolCallId: "ds1", toolName: "detour_start", content: [{ type: "text", text: "{}" }], details: started, isError: false, timestamp: 3 } as never);

		assert.match(await text(t.quiz!.execute("q", { type: "check", nodeId: "a", ...QUIZ } as never)), /detour is open on "x"/);
		assert.match(String((await details(t.detour_end!.execute("de0", {} as never))).error), /not verified/);

		append(chatId, call("quiz", { type: "check", nodeId: "x", ...QUIZ }, "qx1"), answer("qx1", "quiz", { kind: "quiz", correct: false }));
		assert.equal((await details(t.detour_end!.execute("de1", {} as never))).ok, false, "a wrong check does not verify");
		append(chatId, call("quiz", { type: "check", nodeId: "x", ...QUIZ }, "qx2"), answer("qx2", "quiz", { kind: "quiz", correct: true }));
		const ended = await details(t.detour_end!.execute("de2", {} as never));
		assert.deepEqual([ended.ok, ended.resume], [true, "g"]);
		assert.deepEqual(chatStore.getChat(chatId)!.pedagogy!.detours, []);
	});

	it("verifies free-recall checks through judge_recall, which also updates the overlay", async () => {
		const chatId = v2Chat();
		const t = tools(chatId);
		append(chatId, call("explain", { type: "check", nodeId: "a", question: "Why?", correctAnswer: "Because" }, "e1"), answer("e1", "explain", { kind: "explain", text: "because" }));
		const judged = await details(t.judge_recall!.execute("j1", { correct: true } as never));
		assert.equal(judged.ok, true);
		assert.equal(chatStore.getChat(chatId)!.pedagogy!.recallVerdicts!.e1, true);
		assert.equal(overlay.entries.n_a!.highestRetrievalTier, "FreeRecall");
		assert.deepEqual(overlay.entries.n_a!.sources, ["Taught"]);
		assert.match(String((await details(t.judge_recall!.execute("j2", { correct: false } as never))).error), /already judged/);
	});
});

describe("plan_init (v2)", () => {
	it("stores links and milestones, defaulting to the intake DAG for shared ids", async () => {
		const chatId = v2Chat({ plan: undefined });
		const planInit = teacherV2Tools(ctxFor(chatId), createTeacherTools({ chatId, chatStore, jobStore: {} as never, spawn: () => {} }).plan_init).plan_init!;
		const res = await details(planInit.execute("p1", { mermaid: "graph TD\n  a[A] --> m[M] --> g[G]", links: { a: ["n_a"] } } as never));
		assert.equal(res.ok, true);
		assert.deepEqual(chatStore.getChat(chatId)!.pedagogy!.plan, { links: { a: ["n_a"], m: ["n_m"] }, milestones: ["m"] });
	});
});

describe("server turn hook", () => {
	const stores = () => ({
		chatStore,
		masteryStore: mastery,
		sourceCacheStore: { read: () => cache, write: () => {}, delete: () => {} },
		graphStore: { readChains: () => [], readNodes: () => [] } as never,
	});

	it("grades answered checks into the overlay once, and injects node sources on a new node", () => {
		const chatId = v2Chat();
		append(chatId, call("quiz", { type: "check", nodeId: "m", ...QUIZ }, "qm"), answer("qm", "quiz", { kind: "quiz", correct: true }));
		const record = chatStore.getChat(chatId)!;
		const out = pedagogyTurnAppends(stores(), record, [], { type: "continue" });
		assert.equal(overlay.entries.n_m!.fsrs!.reps, 1);
		assert.equal(overlay.entries.n_m!.highestRetrievalTier, "Recognition");
		const marker = out.find((m) => (m as LhMarkerMessage).customType === "node-sources") as LhMarkerMessage;
		assert.match(marker.content, /s1 — X docs/);
		const again = pedagogyTurnAppends(stores(), chatStore.getChat(chatId)!, [], { type: "continue" });
		assert.equal(overlay.entries.n_m!.fsrs!.reps, 1, "a check is graded once");
		assert.equal(again.length, 0, "the same node is not re-grounded");
	});

	it("quotes answered attempts and applies plan feedback", () => {
		const chatId = v2Chat();
		append(chatId, call("attempt", { nodeId: "m", question: "Try" }, "at"));
		const record = chatStore.getChat(chatId)!;
		const appends = inputAppends(record, { type: "answer", toolCallId: "at", answer: { kind: "ask", questionText: "Try", dontKnow: false, answers: [], text: "maybe it doubles", answeredAt: "t" } });
		const out = pedagogyTurnAppends(stores(), record, appends, { type: "answer", toolCallId: "at", answer: {} as never });
		const attempts = out.find((m) => (m as LhMarkerMessage).customType === "attempts") as LhMarkerMessage;
		assert.match(attempts.content, /Attempt 1: maybe it doubles/);
		append(chatId, ...appends);

		const feedback = inputAppends(chatStore.getChat(chatId)!, { type: "plan-feedback", nodeId: "a", action: "already-know" });
		assert.match((feedback.at(-1) as LhMarkerMessage).content, /\[Plan feedback\] The learner marked "A" \(a\) as Already Know/);
		pedagogyTurnAppends(stores(), chatStore.getChat(chatId)!, feedback, { type: "plan-feedback", nodeId: "a", action: "already-know" });
		assert.deepEqual(overlay.entries.n_a!.sources, ["Imported"]);
		assert.equal(chatStore.getChat(chatId)!.pedagogy!.nodeMarks!.a, "Held");
		assert.throws(() => inputAppends(chatStore.getChat(chatId)!, { type: "plan-feedback", nodeId: "nope", action: "skip" }), /no node/);
	});

	it("does nothing on unstamped sessions", () => {
		const chat = chatStore.createChat("v1");
		created.push(chat.id);
		assert.deepEqual(pedagogyTurnAppends(stores(), chatStore.getChat(chat.id)!, [], { type: "continue" }), []);
	});
});
