# Pedagogy v2 (opt-in experiment)

*Status: **implemented, opt-in** (owner decisions 2026-11-27, §4). Off by default: Settings → Agent → Pedagogy → **Pedagogy v2 (experimental)** (`agent.pedagogyV2.enabled`). A session is stamped when it is created (`ChatRecord.pedagogy.v2`) and keeps its flow for life; unstamped sessions run the original prober → teacher → practice loop unchanged. The canonical theory stays in [teaching-methodology.md](teaching-methodology.md); this page documents the experiment.*

## 0. How it works

### Teaching sessions

1. **Intake** replaces the prober ([`tools/intake.ts`](../src/agent/tools/intake.ts), prompt [`prompts/intake/`](../src/agent/prompts/intake/)). The model frames the goal (`frame_goal`: goal, mastery bar, transfer anchors), curates sources (`curate_sources`: Exa with highlights, cached per session in `data/sources/<chatId>/` with `RESOURCES.md`, 7-day TTL), and writes a hidden 10–15 node candidate DAG (`propose_candidate_dag`, validated and repaired by [`candidate-dag.ts`](../src/core/candidate-dag.ts)). Nodes linked to knowledge-graph propositions are pruned or flagged for warm-up from the mastery overlay.
2. **Graph binary search** ([`frontier-search.ts`](../src/core/frontier-search.ts)) is server-driven: `next_probe` picks the Unknown node with the most balanced unknown ancestor/descendant split and fixes the probe kind (milestone → SpotTheFlaw, foundational → TwoTier, otherwise Prediction); the node-bound `probe` refuses any other node or kind; `record_probe` applies Pass/Fail with a verdict floor (a wrong pick is always Fail). Pass → Held (Unknown ancestors LikelyHeld); Fail → Missing (Unknown descendants Blocked). At most 6 probes.
3. **SessionBrief.** When the frontier locks, the brief is compiled and delivered in the `probe-handoff` marker. [`toLlmMessages`](../src/core/native-messages.ts) cuts the teacher's context at that marker, so the intake transcript never reaches it (the UI still shows it). The briefed intake result is the teacher-construction seam (`hasProbeDone`).
4. **Teacher v2** ([`tools/teacher-v2.ts`](../src/agent/tools/teacher-v2.ts), appendix [`prompts/teacher-v2/`](../src/agent/prompts/teacher-v2/)):
   - `attempt` (Productive Failure, ≤ 2 per node); a `check` on a milestone is refused until one is answered; the server appends an `attempts` marker quoting them.
   - `worked_example`: the dock reveals one step at a time and requires a one-sentence why per step.
   - `detour_start` / `detour_end`: the DetourStack ([`detour-stack.ts`](../src/core/detour-stack.ts)) inserts X → B in the plan, locks teaching questions to X, and pops only after a correct check on X posed after the push.
   - `judge_recall` records free-recall verdicts (detours and the overlay need them).
   - `plan_init` accepts proposition `links` and `milestones` (defaulting to the brief's for shared ids).
   - When the current plan node changes, its curated highlights arrive as a `node-sources` marker. Claims end with `[src:s1]` or `[unverified]`; the transcript renders source chips and an **Unverified** badge.
5. **Mastery overlay** ([`mastery-overlay.ts`](../src/core/mastery-overlay.ts), FSRS-4.5 in [`fsrs.ts`](../src/core/fsrs.ts), store `data/mastery-overlay.json`), keyed by proposition id. Teaching writes: answered quiz checks on linked nodes (Good/Again, Recognition credit), judged free recall (FreeRecall credit), Already Know (an Imported entry where none exists).
6. **Plan popup** shows the knowledge frontier (Held / Likely held / Missing / Blocked / Untested / Skipped) with **Already Know / Go Deeper / Skip** per node (a `plan-feedback` input) and an active-detour banner.

### Practice sessions

[`tools/practice-v2.ts`](../src/agent/tools/practice-v2.ts), appendix [`prompts/practice-v2/`](../src/agent/prompts/practice-v2/), ladder in [`retrieval-ladder.ts`](../src/core/retrieval-ladder.ts):

- `problem` declares `tier`. FreeRecall is the default; after a failed conclude on a target, the next problem on it must be one tier lower; a success climbs back to FreeRecall.
- Every submission carries a required Guessing / Unsure / Certain confidence, shown to the model as "submission N, confidence: …".
- `conclude` reports `firstClaimSubmission` and `firstClaimCorrect`. The outcome, hint rung and calibration become an FSRS review per target. Certain + wrong → Again, stability reset, misconception flag, and a self-explanation repair frame that the next problem must address (`selfExplanation: true`). Guessing + right → at most Hard. Only unassisted FreeRecall credits FreeRecall.
- On the first turn and on **Next problem**, a `practice-queue` marker lists the target, 1–2 siblings (co-premises and shared conclusions) and the most overdue proposition (R < 0.85), each with its required tier. A dismissed problem counts as Again.

### Implementation notes (where the build departs from the plan text)

- **First claim by number, not message id.** The model never sees record ids, so `conclude` takes `firstClaimSubmission` (the number in each submission's label) rather than `firstClaimMessageId`.
- **`judge_recall`** was added: with free-recall checks, correctness is the teacher's judgment, and detour verification and the overlay need a recorded verdict.
- **The `probe` tool carries `kind`** (validated against the server's choice), so the dock can require the why on TwoTier probes.
- **The practice queue is injected only** on the session's first turn and on Next problem, not on every between-problem question.
- **Prompt overrides.** Intake and v2 appendix segments are valid override paths, but the Settings prompt editor still lists only the prober, teacher and practice segments.

### Tests

`candidate-dag`, `frontier-search`, `fsrs`, `mastery-overlay`, `detour-stack`, `retrieval-ladder`, `source-cache`, `pedagogy-stores`, `exa-curation`, `intake-tools`, `teacher-v2`, `practice-v2`, `pedagogy-flow` (faux-engine end to end: intake → probe → brief cut → teacher) and `pedagogy-ui`. All run offline.

---

*The sections below are the original audit and the decision record.*

## 1. What the audit found

### 1.1 What already exists (and overlaps the brief)

| Brief item | What the repo already does | Where |
| --- | --- | --- |
| Adaptive probing | A **prober** agent with binary-search *doctrine* (prompt only, no algorithm); ends with `probe_done` (free-form strand assessment) which queues the teacher handoff | `src/agent/prompts/prober/10-probe-doctrine.md`, `src/agent/tools/probe.ts`, `src/core/contracts/probe.ts` |
| Plan DAG | Teacher writes a Mermaid DAG via `plan_init`; `createTree` already rejects cycles, self-loops, duplicate edges, unknown endpoints (it **rejects**, it does not repair) | `src/agent/tools/plan.ts`, `src/core/plan-tree.ts` |
| Predict before teach | Teach `quiz`/`explain` carry `type: "predict" \| "check"`; predictions arrive open, before the step | `src/agent/prompts/teacher/28-predictions.md` |
| Detours | Doctrine only ("re-call `plan_init`, build the missing ground"); nothing structural | `teacher/10-planning.md` |
| Confidence | Teach/probe **quiz** answers carry a 0–100 slider (owner design, 2026-10-01). Practice submissions carry none | `src/core/question-core.ts`, `components/question-dock.tsx`, `components/confidence-rail.tsx` |
| Interleaving, retests, hint ladder, miss classes | Practice **doctrine** (prompt only). `conclude` records `outcome`, `rung` (R0–R5), `missClass` (incl. `structural` = misconception), `retest` | `src/agent/prompts/practice/10-doctrine.md`, `src/agent/tools/practice.ts` |
| Practice targets | `problem.target` already carries **graph proposition ids** (`n_…`) — "the mastery-trace contract" | `src/agent/tools/practice.ts` |
| Web sources | Search port with Tavily/Brave/**Exa**/Firecrawl/Ollama adapters; Exa requests `highlights` but the port flattens them into one ≤500-char `snippet`. Used only by the background `research` job | `src/server/search.ts`, `src/core/search.ts`, `src/agent/tools/web.ts` |
| "Clean context" | The compaction cut (`toLlmMessages`) already replaces history before a marker with a summary — the exact mechanism a SessionBrief seam needs | `src/core/native-messages.ts` |
| "Citations" | Existing `citations.ts` is *learner quotes of tutor text*, not source citations. No source-citation concept exists | `src/core/citations.ts` |

### 1.2 Where the brief collides with recorded owner decisions

These are documented, owner-locked rules the brief would overturn. Each needs an explicit ruling (see §4).

1. **"The graph records objective propositions … not learner understanding levels"** (architecture.md). The brief keeps the graph untouched and adds a *separate* overlay, which is compatible — but:
2. **"Practice outcomes are session evidence, not graph mastery … practice sessions write nothing"** (architecture.md, `chat-handler.ts` onFinish). The FSRS overlay written from practice reverses this.
3. **Prober doctrine** is "owner theory" (teaching-methodology.md §10.1). Replacing conversational probing with a server-driven graph search replaces that doctrine.
4. **Confidence is a 0–100 slider** on quizzes. The brief adds a separate 3-state selector on *practice* submissions; two confidence vocabularies would coexist.
5. **Plan node ids are session-local slugs** chosen by the teacher; graph ids (`n_…`) are global and created post-hoc by extraction. An FSRS overlay "keyed by proposition/node ID" must pick one namespace — they do not map onto each other today.

### 1.3 Layer constraints that shape the design

- `src/core/` may not import agent/server/store (ESLint `import/no-restricted-paths`). All new algorithms live there as pure functions over plain data; storage arrives through new ports in `src/core/ports.ts`.
- `src/agent/` may not import server/store: new tools receive closures (`ctx`) from `chat-handler.ts`, exactly like `planTools` / `practiceTools`.
- `components/` may import **only** `@/src/core` (the barrel). Anything the UI needs (types, status derivations, citation parsing) must be exported from `src/core/index.ts` and be browser-safe (no `node:` imports).
- Agents are rebuilt per turn from the record; all new session state (intake, detour stack) must therefore live in `ChatRecord` and be derived deterministically.

## 2. Proposed architecture (pending §4 decisions)

### 2.1 New pure core modules (`src/core/`, all browser-safe unless noted)

| File | Contents |
| --- | --- |
| `contracts/pedagogy.ts` | Types: `MasteryBar`, `TransferAnchor`, `CandidateNode` (`id`, `title`, `summary`, `milestone: boolean`, `contrastCase?`, `sourceIds[]`), `CandidateDag`, `NodeKnowledge` (`Unknown \| Held \| LikelyHeld \| Missing \| Blocked`), `ProbeKind` (`TwoTier \| Prediction \| SpotTheFlaw`), `IntakeState`, `SessionBrief`, `RetrievalTier`, `MasterySource`, `FsrsState`, `MasteryEntry`, `Confidence3`, `DetourFrame`, `SourceRecord` |
| `candidate-dag.ts` | `validateCandidateDag(raw) → { dag, repairs[], problems[] }`: unique ids, drop dangling edges, deterministic cycle repair (drop the edge that closes a cycle, in input order — reusing `plan-tree.ts` cycle logic, to be exported), size bound 10–15, every milestone has a `contrastCase`, reachability (every node reaches the goal sink; unreachable nodes are pruned and reported) |
| `frontier-search.ts` | `selectProbeNode(dag, states)` — among `Unknown` nodes maximise `min(unknownAncestors, unknownDescendants)`, tie-break by larger sum, then topological order, then id (fully deterministic). `applyProbeOutcome(dag, states, nodeId, Pass\|Fail)` — Pass: node `Held`, `Unknown` ancestors `LikelyHeld`; Fail: node `Missing`, `Unknown` descendants `Blocked`. `frontierLocked(states, turns, maxTurns)`. `compileSessionBrief(...)` |
| `fsrs.ts` | FSRS scheduler math (version/weights **OPEN**, §4): `retrievability(state, now)`, `review(state, grade, now)`, initial state per grade |
| `mastery-overlay.ts` | Pure overlay transforms: `recordReview(entry, {grade, tier, source, at})` (monotonic `highestRetrievalTier`), `resetStability(entry)` for misconceptions, `planningAction(entry, now) → prune \| warmup \| include` with the brief's thresholds (`R ≥ 0.85` + FreeRecall → prune; `0.60 ≤ R < 0.85` → 1-turn warm-up; `R < 0.60` or `Imported`-only → include) |
| `detour-stack.ts` | `push(stack, {resume: B, prerequisite: X, pushedAt})`, `canPop(stack, verified)`, `pop(stack) → {stack, resume}`; invariants: no duplicate frames, no self-detour, bounded depth |
| `retrieval-ladder.ts` | `nextTier(tier, failed)` FreeRecall → CuedRecall → Recognition; `masteredBy(tier, assisted)` (only unassisted FreeRecall); `calibrate(confidence, correct) → {grade, misconception}` (Certain+wrong → misconception + reset; Guessing+right → `Hard`); `selectInterleaved(target, graph, overlay, now)` → target + 1–2 siblings + 1 overdue (`R < 0.85`) |
| `source-cache.ts` | TTL freshness, `renderResourcesMarkdown(sources)`, `highlightsForNode(sources, node)` |
| `source-claims.ts` | Parse the Q5 markers (`[src:s1,s3]`, `[unverified]`) in teacher prose into segments `{text, sourceIds} \| {text, unverified: true} \| {text}` for `chat.tsx` (the wire keeps markers verbatim) |

### 2.2 Ports, stores, record fields

- `src/core/ports.ts`: `MasteryStore` (`read()`, `upsert(id, entry)`), `SourceCacheStore` (`read(chatId)`, `write(chatId, sources)`, `writeResources(chatId, markdown)`).
- `src/store/mastery-overlay.ts` (version-stamped JSON via `atomic-write.ts`), `src/store/source-cache.ts`; wired in `src/server/stores.ts`; paths added to `config.ts` (`PATHS`).
- `ChatRecord` (`contracts/chat.ts`): optional `intake?: IntakeState`, `detours?: DetourFrame[]`. Optional fields read absent on old records; whether this needs a `CURRENT_CHAT_VERSION` bump will be checked against `tests/golden-fixtures.test.ts`.
- New custom markers (`native-messages.ts`): `session-brief` (a **context cut** for teacher turns, reusing the compaction-cut path in `toLlmMessages` so probing transcripts never reach the teacher while the UI still shows them), `node-sources` (highlights for the active node), `plan-feedback` (frontier-view actions).

### 2.3 Agent and server wiring

- **Intake (under the Q1 toggle, server-driven per Q3):** tools `frame_goal` (records MasteryBar + TransferAnchors gathered via `ask_user_question`), `curate_sources`, `propose_candidate_dag` (validated + repaired by core; hidden from the learner), `next_probe` (server chooses the node with `selectProbeNode` and the probe kind), a probe question tool for `TwoTier` / `Prediction` / `SpotTheFlaw` rendered through the existing quiz dock, and outcome recording → `applyProbeOutcome`. When `frontierLocked`, the server compiles the `SessionBrief`, appends the `session-brief` marker and queues the existing handoff steer.
- **CurateSources (Q4):** a synchronous `curate_sources({queries})` tool (bounded timeout; failure degrades to "no sources", never blocks) calling a new `exaCurate` method in `src/server/search.ts` that reuses the Exa key/request shape but keeps the full highlight array (the existing `exaProvider` stays unchanged for `research`). Absent Exa key → the tool is still registered but returns an honest "curation unavailable" result. Cache + `RESOURCES.md` through `SourceCacheStore`.
- **Teacher grounding:** when the derived current plan node changes, inject a `node-sources` marker with only that node's highlights (append-only, cache-friendly — not a per-turn system-prompt rewrite). New prompt fragment `teacher/35-sources.md` defines the citation marker contract.
- **Productive Failure, Self-Explanation, DetourStack** (enforcement level OPEN): teach-quiz node gate, a `worked_example` step-gated question tool, and `detour_start` / `detour_end` tools backed by `detour-stack.ts` (inserting X with an `X → B` edge via `createTree`; teach-quiz `nodeId` constrained to the top frame while a detour is open).
- **Practice:** `problem` gains `tier`; `conclude` triggers a deterministic overlay update for `target` ids (grade from outcome + rung + confidence via `calibrate`); a `practice-queue` marker from `selectInterleaved` is injected at session start and after each conclude.
- `chat-handler.ts`: construct the new tool contexts, pass the stores, write the overlay on settle for practice, and honour the feature gate (Q1).

### 2.4 UI (`components/`)

- `plan-block.tsx` (`PlanPopup`): node knowledge styling (Held / LikelyHeld / Missing / Blocked / Unknown), per-node **Already Know / Go Deeper / Skip** actions posting a new `plan-feedback` input event through the existing `POST /api/chat`, and an active-detour banner.
- `chat.tsx` / `md-blocks.tsx`: source chips for cited claims, an **Unverified** badge for uncited claims.
- `practice-dock.tsx`: 3-state confidence toggle (**Guessing / Unsure / Certain**) sent with the thinking submission; shown on `ThinkingCard`.
- Before touching `app/` or components, read the relevant guide in `node_modules/next/dist/docs/` (AGENTS.md).

### 2.5 Tests (deterministic, no network)

`tests/candidate-dag.test.ts`, `frontier-search.test.ts`, `fsrs.test.ts` (reference values from the chosen FSRS spec), `mastery-overlay.test.ts`, `detour-stack.test.ts`, `retrieval-ladder.test.ts`, `source-cache.test.ts`, `source-claims.test.ts`, store round-trips, an Exa curation adapter test with a stubbed `fetch` (pattern of `tests/exa-integration.test.ts`), and faux-engine flow tests for intake → brief → teacher and practice → overlay (pattern of `tests/chat-flow.test.ts`, `tests/practice-flow.test.ts`). `npm test`, `npm run lint` and `npm run typecheck` gate every phase.

### 2.6 Delivery order

One commit series per phase, each green on tests/lint/typecheck: **A** core + tests → **B** ports/stores/record fields + settings toggle → **C** agent/server wiring + prompt fragments (wording shown for approval before commit) → **D** UI → **E** docs (`architecture.md`, prompts README; methodology per Q15).

All decisions are recorded in §4.

## 3. Baseline

`npm ci` + `npm test` on the untouched branch: see the session report for the result.

## 4. Decisions

### 4.1 Decided (owner, 2026-11-27)

- **Q1 Gating — opt-in setting.** A new settings toggle (name to be confirmed with the settings schema work; working name `agent.pedagogyV2`). Off = today's behaviour unchanged and still pinned by the existing tests. On = the new intake, SessionBrief, overlay, Productive Failure, DetourStack and practice ladder. Every new tool, prompt fragment and marker is registered only when the toggle is on.
- **Q2 Overlay key — graph proposition ids (`n_…`).** Practice writes the overlay directly from `problem.target`. Candidate-DAG and plan nodes carry optional `propositionIds` that the model sets through the graph readers; teaching writes and planning-time pruning apply only to linked nodes. Unlinked nodes are always `include`.
- **Q3 Intake loop — server-driven.** The model calls `next_probe`; the server picks the node with `selectProbeNode`, fixes the probe kind, and refuses a probe on any other node. Outcomes are recorded through a tool. When `frontierLocked` (or after the probe cap), the server compiles the `SessionBrief`, appends the `session-brief` cut marker and queues the handoff. Under the toggle the intake agent has no `probe_done`.
- **Q4 Curation — Exa only; model-written queries.** The intake model calls `curate_sources` with its queries (primary docs/publications plus pitfalls/contrast cases); the server runs them on Exa with highlights. No Exa key → curation is skipped with an honest note, the candidate DAG is built ungrounded, and every factual claim renders Unverified.
- **Q5 Citations — explicit both ways.** Cited claims end with `[src:s1,s3]`; factual claims from model memory end with `[unverified]`. `chat.tsx` renders source chips and an **Unverified** badge; unmarked prose (motivation, transitions, questions) gets no badge. Markers stay on the wire so the model sees its own history.

### 4.2 Decided (owner, 2026-11-27, second round)

- **Q6 FSRS — FSRS-4.5 with the 17 published default weights**, fixed decay −0.5, `R = (1 + 19/81 · t/S)^−0.5`. No optimizer.
- **Q7 Source cache — per session, 7-day TTL**: `data/sources/<chatId>/sources.json` + `RESOURCES.md`; deleting the session deletes the folder.
- **Q8 Probe grading — model records, verdict floor.** Probes use the quiz dock (TwoTier requires the thinking "why"). The model calls `record_probe(outcome, misconception?)`; a wrong MCQ pick is always Fail (server-enforced); a right pick is Pass unless the model judges the why wrong.
- **Q9 Productive Failure — tool-enforced + marker.** New `attempt` question type (free text). A `check` on a milestone node is refused until an answered `attempt` exists for it (at most 2 attempts). The server then appends an `attempts` marker quoting them; the teacher fragment requires contrasting them with the canonical concept.
- **Q10 Self-explanation — client unlock, model reviews.** `worked_example` question tool with steps committed up front; any non-empty sentence unlocks the next step in the dock without inference; all explanations return as the tool result and the teacher repairs wrong whys.
- **Q11 Detour pop — correct check on X.** `detour_end` is refused until a `check` tagged X, posed after the push, was answered correctly. While a detour is open, teach questions must target the top frame's node. Pop returns B and tells the teacher to resume it.
- **Q12a Calibration — first claim, judged at conclude.** The 3-state selector is required on every practice submission; `conclude` gains `firstClaimCorrect` and `firstClaimMessageId`; calibration pairs that claim's confidence with its correctness (Certain+wrong → Misconception + stability reset + repair frame; Guessing+right → grade Hard).
- **Q12b Ladder and repair — tier field + repair frame.** `problem` gains required `tier`; CuedRecall = statement includes a cue; Recognition = statement lists labelled options. After a failed conclude, the next pose on that target must be one tier lower (server-enforced). Certain+wrong pushes a practice detour frame `{target, kind: self-explanation}`; the next problem must be a self-explanation demand on that target; the frame pops when it concludes solved.
- **Q13 Siblings — co-premises + shared conclusion.** Other premises of any chain where P is a premise, plus other propositions concluded from any of P's premises; ranked by lowest retrievability, then id.
- **Q14 Frontier actions — held / expand / drop.** Already Know: node marked Held for the session; linked propositions get an `Imported` overlay entry if they have none; teacher told to skip it (one quick check allowed). Go Deeper: teacher told to expand the node into finer sub-nodes via `plan_init`. Skip: node marked Skipped; teacher removes it unless something depends on it, then says why.
- **Q15 Docs — separate experiment doc.** `teaching-methodology.md` untouched; this plan becomes `docs/pedagogy-v2.md` at the end, with pointers from `architecture.md` and the prompts README.
