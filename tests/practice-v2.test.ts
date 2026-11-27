/**
 * Pedagogy v2 practice: the retrieval ladder on `problem`, calibration and
 * overlay writes on `conclude`, self-explanation repair frames, required
 * confidence on submissions, and the interleaved practice queue.
 */

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import { practiceTools } from "../src/agent/tools/practice.ts";
import { pedagogyTurnAppends } from "../src/server/pedagogy.ts";
import type { MasteryOverlay } from "../src/core/contracts.ts";
import { inputAppends } from "../src/core/input-events.ts";
import { newGraphContextMessage, type LhMarkerMessage, type LhMessage } from "../src/core/native-messages.ts";
import { chatStore } from "../src/store/chats.ts";
import { PATHS } from "../config.ts";

const created: string[] = [];
after(() => {
	for (const id of created) fs.rmSync(path.join(PATHS.chats, `${id}.json`), { force: true });
});

let overlay: MasteryOverlay;
const mastery = { read: () => overlay, update: (fn: (o: MasteryOverlay) => MasteryOverlay) => (overlay = fn(overlay)) };
beforeEach(() => {
	overlay = { version: 1, entries: {} };
});

function practiceChat(): string {
	const chat = chatStore.createChat("Practice v2", "practice");
	created.push(chat.id);
	chatStore.updatePedagogy(chat.id, () => ({ v2: true }));
	chatStore.saveMessages(chat.id, [newGraphContextMessage([{ id: "n_a", name: "A", statement: "a" }, { id: "n_b", name: "B", statement: "b" }], [])]);
	return chat.id;
}

let seq = 0;
function pair(name: string, args: Record<string, unknown>, id = `p${++seq}`): LhMessage[] {
	return [
		{ id: `m_${id}`, role: "assistant", content: [{ type: "toolCall", id, name, arguments: args }], api: "x", provider: "x", model: "x", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, stopReason: "toolUse", timestamp: 1 } as never,
		{ id: `r_${id}`, role: "toolResult", toolCallId: id, toolName: name, content: [{ type: "text", text: "ok" }], details: null, isError: false, timestamp: 2 } as never,
	];
}
function append(chatId: string, ...messages: LhMessage[]): void {
	chatStore.saveMessages(chatId, [...chatStore.getChat(chatId)!.messages, ...messages]);
}
const PROBLEM = { statement: "S", mode: "recall", modelSolution: "M" };
const tools = (chatId: string) => practiceTools({ chatId, chatStore, v2: { mastery, updatePedagogy: chatStore.updatePedagogy, now: () => new Date("2026-03-01T00:00:00Z") } });
const text = async (p: Promise<{ content: Array<{ type: string; text?: string }> }>) => (await p).content.map((c) => c.text ?? "").join("\n");

describe("problem: the retrieval ladder", () => {
	it("requires a tier, defaults to FreeRecall and steps down one tier after a failure", async () => {
		const chatId = practiceChat();
		assert.match(await text(tools(chatId).problem!.execute("x", { ...PROBLEM, target: ["n_a"] } as never)), /tier is required/);
		assert.match(await text(tools(chatId).problem!.execute("x", { ...PROBLEM, target: ["n_a"], tier: "CuedRecall" } as never)), /requires tier FreeRecall/);
		append(chatId, ...pair("problem", { ...PROBLEM, target: ["n_a"], tier: "FreeRecall" }), ...pair("conclude", { outcome: "surrendered", verdict: "v", rung: "R5", missClass: "cue", retest: true }));
		assert.match(await text(tools(chatId).problem!.execute("y", { ...PROBLEM, target: ["n_a"], tier: "FreeRecall" } as never)), /requires tier CuedRecall/);
		assert.match(await text(tools(chatId).problem!.execute("z", { ...PROBLEM, target: ["n_a"], tier: "CuedRecall" } as never)), /posed|Problem/i);
	});
});

describe("conclude: calibration, overlay and repairs", () => {
	it("Certain + wrong first claim → Again, stability reset, repair frame; a solved repair pops it", async () => {
		const chatId = practiceChat();
		append(chatId, ...pair("problem", { ...PROBLEM, target: ["n_a"], tier: "FreeRecall" }, "prob1"));
		// Two submissions: the first claims an answer with confidence Certain.
		const s1 = inputAppends(chatStore.getChat(chatId)!, { type: "thinking", problemCallId: "prob1", text: "It's 4", confidence: "Certain" });
		assert.match((s1.at(-1) as LhMarkerMessage).content, /submission 1, confidence: Certain/);
		append(chatId, ...s1);
		append(chatId, ...inputAppends(chatStore.getChat(chatId)!, { type: "thinking", problemCallId: "prob1", text: "oh, 5", confidence: "Unsure" }));
		assert.throws(() => inputAppends(chatStore.getChat(chatId)!, { type: "thinking", problemCallId: "prob1", text: "no confidence" }), /Choose your confidence/);

		const concluded = await text(tools(chatId).conclude!.execute("conc1", { outcome: "solved", verdict: "v", rung: null, missClass: "structural", retest: true, firstClaimSubmission: 1, firstClaimCorrect: false } as never));
		assert.match(concluded, /Misconception flagged/);
		const entry = overlay.entries.n_a!;
		assert.equal(entry.fsrs!.stability, 0.4872);
		assert.ok(entry.misconception);
		assert.equal(entry.highestRetrievalTier, null);
		assert.deepEqual(chatStore.getChat(chatId)!.pedagogy!.detours!.map((f) => f.kind === "self-explanation" && f.target), ["n_a"]);
		append(chatId, ...pair("conclude", { outcome: "solved", verdict: "v", rung: null, missClass: "structural", retest: true }, "conc1"));

		assert.match(await text(tools(chatId).problem!.execute("r0", { ...PROBLEM, target: ["n_a"], tier: "FreeRecall" } as never)), /self-explanation repair is due on n_a/);
		append(chatId, ...pair("problem", { ...PROBLEM, target: ["n_a"], tier: "FreeRecall", selfExplanation: true }, "prob2"));
		await tools(chatId).conclude!.execute("conc2", { outcome: "solved", verdict: "v", rung: null, missClass: null, retest: false, firstClaimSubmission: null, firstClaimCorrect: null } as never);
		assert.deepEqual(chatStore.getChat(chatId)!.pedagogy!.detours, []);
		assert.equal(overlay.entries.n_a!.highestRetrievalTier, "FreeRecall");
		assert.equal(overlay.entries.n_a!.fsrs!.reps, 2);
	});

	it("Guessing + right first claim caps the grade at Hard; hints cap the credited tier", async () => {
		const chatId = practiceChat();
		append(chatId, ...pair("problem", { ...PROBLEM, target: ["n_b"], tier: "FreeRecall" }, "pb"));
		append(chatId, ...inputAppends(chatStore.getChat(chatId)!, { type: "thinking", problemCallId: "pb", text: "maybe 3?", confidence: "Guessing" }));
		await tools(chatId).conclude!.execute("cb", { outcome: "solvedWithHints", verdict: "v", rung: "R1", missClass: null, retest: false, firstClaimSubmission: 1, firstClaimCorrect: true } as never);
		const entry = overlay.entries.n_b!;
		assert.equal(entry.fsrs!.stability, 1.4003, "first review at Hard seeds S0(Hard)");
		assert.equal(entry.highestRetrievalTier, "CuedRecall");
	});
});

describe("practice queue", () => {
	it("interleaves on the first turn and on Next, flagging a due repair", () => {
		const chatId = practiceChat();
		const graphStore = {
			readChains: () => [{ id: "c", premises: ["n_a", "n_b"], conclusion: "n_c", createdAt: "t", provenance: [] }],
			readNodes: () => [{ id: "n_a", name: "A" }, { id: "n_b", name: "B" }],
		} as never;
		const stores = { chatStore, masteryStore: mastery, sourceCacheStore: { read: () => ({ version: 1 as const, sources: [] }), write: () => {}, delete: () => {} }, graphStore };
		const first = pedagogyTurnAppends(stores, chatStore.getChat(chatId)!, [], { type: "text", text: "go" });
		const queue = first[0] as LhMarkerMessage;
		assert.equal(queue.customType, "practice-queue");
		assert.match(queue.content, /\[n_a\] A — target; required tier: FreeRecall/);
		assert.match(queue.content, /\[n_b\] B — sibling/);
		append(chatId, ...first);
		assert.deepEqual(pedagogyTurnAppends(stores, chatStore.getChat(chatId)!, [], { type: "text", text: "a question" }), [], "no queue mid-pause");

		chatStore.updatePedagogy(chatId, (s) => ({ ...s!, detours: [{ kind: "self-explanation", target: "n_b", pushedBy: "c", pushedAt: "t" }] }));
		const next = pedagogyTurnAppends(stores, chatStore.getChat(chatId)!, [], { type: "next" });
		assert.match((next[0] as LhMarkerMessage).content, /\[n_b\] B — target — SELF-EXPLANATION REPAIR/);
	});
});
