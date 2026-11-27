/**
 * Pedagogy v2 UI (static render, no browser): the plan frontier panel,
 * detour-aware plan trees, citation chips / Unverified badges, the
 * self-explanation worked-example form and the practice confidence toggle.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { Root } from "hast";
import { PlanFrontierPanel, latestTree, type PopupMessage } from "../components/plan-block.tsx";
import { MarkdownSup, SourceClaimsContext, rehypeSourceClaims } from "../components/source-claims.tsx";
import { WorkedExampleForm } from "../components/question-dock.tsx";
import { PracticeDock } from "../components/practice-dock.tsx";
import type { PedagogyState, PlanTree, SourceRecord } from "../src/core/contracts.ts";

const TREE: PlanTree = { nodes: [{ id: "a", title: "Alpha" }, { id: "g", title: "Goal" }], edges: [{ from: "a", to: "g" }], version: 1 };

describe("plan frontier", () => {
	it("lists nodes with their knowledge state and the three actions", () => {
		const pedagogy: PedagogyState = { v2: true, nodeMarks: { a: "Held" }, intake: { transferAnchors: [], probes: [], states: { g: "Missing" } } };
		const html = renderToStaticMarkup(<PlanFrontierPanel tree={TREE} current="g" frontier={{ pedagogy, canSend: true, onFeedback: () => {} }} />);
		assert.match(html, /data-testid="frontier-a"[\s\S]*Held/);
		assert.match(html, /data-testid="frontier-g"[\s\S]*Missing/);
		for (const action of ["already-know", "go-deeper", "skip"]) assert.match(html, new RegExp(`frontier-a-${action}`));
		assert.doesNotMatch(html, /disabled=""/);
		const locked = renderToStaticMarkup(<PlanFrontierPanel tree={TREE} current={null} frontier={{ pedagogy, canSend: false, onFeedback: () => {} }} />);
		assert.match(locked, /disabled=""/);
	});

	it("reads the tree a detour inserted", () => {
		const detourTree: PlanTree = { ...TREE, nodes: [...TREE.nodes, { id: "x", title: "X" }], version: 2 };
		const messages: PopupMessage[] = [
			{ parts: [{ type: "tool-plan_init", state: "output-available", output: { ok: true, tree: TREE } }] },
			{ parts: [{ type: "tool-detour_start", state: "output-available", output: { ok: true, tree: detourTree } }] },
		];
		assert.equal(latestTree(messages)?.version, 2);
	});
});

describe("source claims", () => {
	it("rewrites markers in text but never inside code", () => {
		const tree: Root = { type: "root", children: [
			{ type: "element", tagName: "p", properties: {}, children: [{ type: "text", value: "Fact [src:s1]. Memory [unverified]." }] },
			{ type: "element", tagName: "code", properties: {}, children: [{ type: "text", value: "[unverified]" }] },
		] };
		rehypeSourceClaims()(tree);
		const p = tree.children[0] as { children: Array<{ type: string; tagName?: string; properties?: Record<string, unknown> }> };
		assert.deepEqual(p.children.map((c) => c.tagName ?? c.type), ["text", "sup", "text", "sup", "text"]);
		assert.equal(p.children[1]!.properties!.dataClaim, "s1");
		assert.equal(((tree.children[1] as { children: Array<{ value: string }> }).children[0]!).value, "[unverified]");
	});

	it("renders chips from the session's sources and the Unverified badge", () => {
		const sources: SourceRecord[] = [{ id: "s1", url: "https://docs.example", title: "Docs", highlights: [], kind: "primary", query: "q", fetchedAt: "t" }];
		const html = renderToStaticMarkup(
			<SourceClaimsContext.Provider value={sources}>
				<MarkdownSup className="lh-claim" data-claim="s1,s9">s1,s9</MarkdownSup>
				<MarkdownSup className="lh-claim" data-claim="unverified">unverified</MarkdownSup>
				<MarkdownSup>2</MarkdownSup>
			</SourceClaimsContext.Provider>,
		);
		assert.match(html, /href="https:\/\/docs\.example"[^>]*title="Docs"/);
		assert.match(html, /Unknown source id/);
		assert.match(html, /data-testid="claim-unverified"[^>]*>Unverified</);
		assert.match(html, /<sup>2<\/sup>/);
	});
});

describe("self-explanation and confidence", () => {
	it("shows only the first worked step until it is explained", () => {
		const html = renderToStaticMarkup(<WorkedExampleForm input={{ nodeId: "a", title: "Chain rule", steps: [{ content: "Step one" }, { content: "Step two" }] }} onSubmit={() => {}} disabled={false} />);
		assert.match(html, /worked-step-1/);
		assert.doesNotMatch(html, /worked-step-2/);
		assert.match(html, /data-testid="worked-next"[^>]*disabled/);
		assert.match(html, /Next step/);
	});

	it("the practice dock blocks submission until a confidence is chosen", () => {
		const props = { problemCallId: "p", input: { statement: "Solve it" }, expanded: true, onExpand: () => {}, onSubmit: () => {} };
		const without = renderToStaticMarkup(<PracticeDock {...props} />);
		assert.doesNotMatch(without, /practice-confidence/);
		const missing = renderToStaticMarkup(<PracticeDock {...props} confidence={{ value: null, onChange: () => {} }} />);
		assert.match(missing, /data-testid="practice-confidence"/);
		assert.match(missing, /choose your confidence to submit/);
		const chosen = renderToStaticMarkup(<PracticeDock {...props} confidence={{ value: "Certain", onChange: () => {} }} />);
		assert.match(chosen, /aria-checked="true"[^>]*data-testid="practice-confidence-Certain"/);
	});
});
