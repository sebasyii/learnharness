/**
 * Pedagogy v2 end to end through the real turn handler with a scripted
 * (faux) engine — zero tokens, no network: a v2-stamped session runs the
 * intake (frame → curate → DAG pruned by the mastery overlay → the
 * server-selected probe), the learner answers, record_probe locks the
 * frontier and the brief handoff fires, and the teacher's first request
 * carries only the brief (the context cut).
 */

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { after, it } from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxText, fauxToolCall, type FauxResponseStep } from "@earendil-works/pi-ai";
import { createIntakeAgent, createTeacherAgent } from "../src/agent/teacher-agent.ts";
import { handleChatInput } from "../src/server/chat-handler.ts";
import { runningTurn } from "../src/server/turn-runs.ts";
import { isTurnRunning } from "../src/server/turn-liveness.ts";
import { chatStore } from "../src/store/chats.ts";
import { jobStore } from "../src/store/jobs.ts";
import { buildAnswer, normalizeOptions, resolveCorrect, type QuestionData } from "../src/core/question-core.ts";
import { hasProbeDone, type LhMarkerMessage } from "../src/core/native-messages.ts";
import type { MasteryOverlay, SteerMessage } from "../src/core/contracts.ts";
import type { PiEngine } from "../src/agent/models.ts";
import type { TurnInput } from "../src/core/input-events.ts";
import { PATHS } from "../config.ts";

process.env.OPENROUTER_API_KEY ??= "test-key-presence-gate";

const created: string[] = [];
after(() => {
	for (const id of created) fs.rmSync(path.join(PATHS.chats, `${id}.json`), { force: true });
});

const strong = { fsrs: { difficulty: 5, stability: 1000, retrievability: 1, lastReviewed: new Date().toISOString(), reps: 3, lapses: 0 }, highestRetrievalTier: "FreeRecall" as const, sources: ["Practiced" as const] };
let overlay: MasteryOverlay = { version: 1, entries: Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`n_${i}`, strong])) };

const DAG = {
	goal: "n9",
	nodes: Array.from({ length: 10 }, (_, i) => ({ id: `n${i}`, title: `Node ${i}`, propositionIds: i < 9 ? [`n_${i}`] : [] })),
	edges: Array.from({ length: 9 }, (_, i) => ({ from: `n${i}`, to: `n${i + 1}` })),
};
const PROBE = { nodeId: "n9", kind: "Prediction", question: "What happens at node 9?", options: [{ label: "It works", value: "a" }, { label: "It fails", value: "b" }], explanation: "Because.", correctAnswer: "a" };

const seen: string[][] = [];
function engine(): PiEngine {
	const faux = createFauxCore({});
	const record = (context: { messages: unknown[] }) => seen.push(context.messages.map((m) => JSON.stringify((m as { content: unknown }).content)));
	const steps: FauxResponseStep[] = [
		// Intake turn 1: frame, curate, propose, ask the server, probe.
		(c) => (record(c), fauxAssistantMessage([fauxToolCall("frame_goal", { goal: "Understand node 9", masteryBar: "Applied", transferAnchors: [{ domain: "cooking" }] }, { id: "fg" })], { stopReason: "toolUse" })),
		(c) => (record(c), fauxAssistantMessage([fauxToolCall("curate_sources", { queries: [{ query: "node 9", kind: "primary" }] }, { id: "cs" })], { stopReason: "toolUse" })),
		(c) => (record(c), fauxAssistantMessage([fauxToolCall("propose_candidate_dag", DAG, { id: "pd" })], { stopReason: "toolUse" })),
		(c) => (record(c), fauxAssistantMessage([fauxToolCall("next_probe", {}, { id: "np" })], { stopReason: "toolUse" })),
		(c) => (record(c), fauxAssistantMessage([fauxToolCall("probe", PROBE, { id: "probe-1" })], { stopReason: "toolUse" })),
		// Intake turn 2 (after the answer): record → briefed.
		(c) => (record(c), fauxAssistantMessage([fauxToolCall("record_probe", { outcome: "Pass" }, { id: "rp" })], { stopReason: "toolUse" })),
		(c) => (record(c), fauxAssistantMessage([fauxText("Thanks — your teacher takes it from here.")])),
		// Teacher turn (the handoff wake).
		(c) => (record(c), fauxAssistantMessage([fauxText("Here is the plan.")])),
	];
	faux.setResponses(steps);
	return { model: faux.getModel(), streamFn: faux.streamSimple };
}

const delivered: SteerMessage[] = [];
function factory(chatId: string, e: PiEngine): Parameters<typeof handleChatInput>[2] {
	return (opts) => opts.teaching
		? createTeacherAgent({ chatId, chatStore, jobStore, spawn: () => {}, v2: { chatId, chatStore, mastery: { read: () => overlay, update: (fn) => (overlay = fn(overlay)) } } }, { ...opts, engine: e })
		: createIntakeAgent({
			chatId, chatStore, jobStore, spawn: () => {},
			sourceCache: { read: () => ({ version: 1, sources: [] }), write: () => {}, delete: () => {} },
			mastery: { read: () => overlay, update: (fn) => (overlay = fn(overlay)) },
			curationSearch: () => null,
			deliver: (s) => delivered.push(s),
		}, { ...opts, engine: e });
}

async function turn(chatId: string, input: TurnInput, f: Parameters<typeof handleChatInput>[2]): Promise<void> {
	const ack = await handleChatInput(chatId, input, f);
	assert.equal(ack.status, 200, await ack.clone().text());
	const handle = runningTurn(chatId);
	if (handle) await new Response(handle.subscribe()).text();
	for (let i = 0; i < 200 && isTurnRunning(chatId); i++) await new Promise((r) => setTimeout(r, 10));
}

it("runs intake → server-selected probe → brief handoff → a teacher that sees only the brief", async () => {
	const chat = chatStore.createChat("Pedagogy v2 flow");
	created.push(chat.id);
	chatStore.saveSettings(chat.id, { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" } });
	chatStore.updatePedagogy(chat.id, () => ({ v2: true }));
	const e = engine();
	const f = factory(chat.id, e);

	await turn(chat.id, { type: "text", text: "Teach me node 9" }, f);
	let record = chatStore.getChat(chat.id)!;
	const intake = record.pedagogy!.intake!;
	assert.deepEqual(intake.overlayHeld, ["n0", "n1", "n2", "n3", "n4", "n5", "n6", "n7", "n8"], "the mastery record pruned every linked node");
	assert.deepEqual(intake.pending, { nodeId: "n9", kind: "Prediction" });
	assert.equal(hasProbeDone(record.messages), false);

	const options = normalizeOptions(PROBE.options);
	const qd: QuestionData = { id: "probe-1", kind: "quiz", question: PROBE.question, mode: "single-select", options, correctIndices: resolveCorrect(PROBE.correctAnswer, options).indices, explanation: PROBE.explanation, createdAt: new Date().toISOString() };
	await turn(chat.id, { type: "answer", toolCallId: "probe-1", answer: { ...buildAnswer(qd, { values: ["a"] }), tool: "probe" } }, f);
	record = chatStore.getChat(chat.id)!;
	assert.ok(record.pedagogy!.intake!.brief, "the brief is compiled");
	assert.equal(hasProbeDone(record.messages), true, "the briefed result is the teacher seam");
	assert.equal(delivered.length, 1);
	assert.match((delivered[0] as LhMarkerMessage).content, /\[Session brief\][\s\S]*Held \(demonstrated/);

	const before = seen.length;
	await turn(chat.id, { type: "steers", steers: [delivered[0]!] }, f);
	const teacherCall = seen[before]!;
	assert.equal(teacherCall.length, 2, "system prompt + the brief: the teacher's context starts at the brief");
	assert.match(teacherCall[0]!, /Session mechanics \(pedagogy v2\)/, "the v2 teacher appendix is composed");
	assert.match(teacherCall[1]!, /Session brief/);
	assert.doesNotMatch(teacherCall.join(" "), /frame_goal|What happens at node 9/);
	record = chatStore.getChat(chat.id)!;
	assert.equal(record.messages.at(-1)!.role, "assistant");
});
