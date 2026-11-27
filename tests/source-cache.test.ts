/**
 * Curated-source cache logic and citation markers (pedagogy v2).
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	cachedQueryResults,
	emptySourceCache,
	formatNodeSources,
	isFresh,
	mergeSources,
	renderResourcesMarkdown,
	sourcesForNode,
} from "../src/core/source-cache.ts";
import { citedSourceIds, claimMarkersToLinks, hasClaimMarkers, parseClaimMarkers } from "../src/core/source-claims.ts";

const T0 = new Date("2026-01-01T00:00:00Z");
const DAY = 24 * 60 * 60 * 1000;

describe("source cache", () => {
	const incoming = [
		{ url: "https://a.example/doc", title: "A docs", highlights: ["  first   point ", "first point", "second"], kind: "primary" as const, query: "Topic docs" },
		{ url: "https://b.example/pit", title: "B pitfalls", highlights: ["watch out"], kind: "pitfall" as const, query: "topic pitfalls" },
	];

	it("assigns stable ids, dedupes highlights and URLs", () => {
		const first = mergeSources(emptySourceCache(), incoming, T0);
		assert.deepEqual(first.ids, ["s1", "s2"]);
		assert.deepEqual(first.cache.sources[0]!.highlights, ["first point", "second"]);
		const again = mergeSources(first.cache, [{ ...incoming[0]!, highlights: ["new"] }, { url: "https://c.example", title: "", highlights: [], kind: "primary", query: "q" }], new Date(T0.getTime() + DAY));
		assert.deepEqual(again.ids, ["s1", "s3"]);
		assert.deepEqual(again.cache.sources[0]!.highlights, ["new"]);
		assert.equal(again.cache.sources[2]!.title, "https://c.example");
	});

	it("serves a query from cache only while every hit is fresh (7 days)", () => {
		const { cache } = mergeSources(emptySourceCache(), incoming, T0);
		assert.equal(cachedQueryResults(cache, "  topic   DOCS ", new Date(T0.getTime() + 6 * DAY))!.length, 1);
		assert.equal(cachedQueryResults(cache, "topic docs", new Date(T0.getTime() + 8 * DAY)), null);
		assert.equal(cachedQueryResults(cache, "unseen", T0), null);
		assert.equal(isFresh({ fetchedAt: "garbage" }, T0), false);
	});

	it("selects and formats a node's sources", () => {
		const { cache } = mergeSources(emptySourceCache(), incoming, T0);
		const picked = sourcesForNode(cache, ["s2", "s9", "s1"]);
		assert.deepEqual(picked.map((s) => s.id), ["s2", "s1"]);
		const text = formatNodeSources({ id: "node", title: "Node" }, picked);
		assert.match(text, /\[src:<id>\]/);
		assert.match(text, /s2 — B pitfalls \(pitfall \/ contrast\)/);
		assert.match(formatNodeSources({ id: "node", title: "Node" }, []), /no curated source/);
	});

	it("renders RESOURCES.md by kind", () => {
		const { cache } = mergeSources(emptySourceCache(), incoming, T0);
		const md = renderResourcesMarkdown(cache);
		assert.match(md, /^# Resources/);
		assert.ok(md.indexOf("## Primary sources") < md.indexOf("## Pitfalls and contrasting cases"));
		assert.match(md, /### s1 — \[A docs\]\(https:\/\/a\.example\/doc\)/);
		assert.match(renderResourcesMarkdown(emptySourceCache()), /No sources were curated/);
	});
});

describe("source claims", () => {
	const prose = "Gradients flow backwards [src:s1, s3]. Adam was published in 2014 [unverified]. Why does this matter?";

	it("parses cite and unverified markers in order", () => {
		assert.deepEqual(parseClaimMarkers(prose), [
			{ type: "text", text: "Gradients flow backwards " },
			{ type: "cite", sourceIds: ["s1", "s3"] },
			{ type: "text", text: ". Adam was published in 2014 " },
			{ type: "unverified" },
			{ type: "text", text: ". Why does this matter?" },
		]);
		assert.deepEqual(citedSourceIds(prose), ["s1", "s3"]);
		assert.equal(hasClaimMarkers(prose), true);
		assert.equal(hasClaimMarkers("plain [link](x)"), false);
	});

	it("rewrites markers as lh-source links", () => {
		assert.equal(claimMarkersToLinks("A [src:s2]. B [UNVERIFIED]."), "A [s2](lh-source:s2). B [Unverified](lh-source:unverified).");
	});
});
