/**
 * Pedagogy v2 source curation: the Exa adapter keeps the highlight array
 * (stubbed fetch, no network) and never echoes error bodies.
 */

import assert from "node:assert/strict";
import { it } from "node:test";
import { exaCurationSearch } from "../src/server/search.ts";

it("requests highlights and keeps them per result", async () => {
	const search = exaCurationSearch("exa-key", async (url, init) => {
		assert.equal(url, "https://api.exa.ai/search");
		assert.equal((init.headers as Record<string, string>)["x-api-key"], "exa-key");
		const body = JSON.parse(String(init.body)) as { query: string; numResults: number; contents: { highlights: boolean } };
		assert.deepEqual([body.query, body.numResults, body.contents.highlights], ["backprop", 5, true]);
		return new Response(JSON.stringify({
			results: [
				{ title: "Docs", url: "https://docs.example/bp", highlights: ["  one\n two ", "three", 4] },
				{ title: "", url: "ftp://nope.example" },
				{ url: "https://bare.example" },
			],
		}));
	});
	assert.deepEqual(await search("backprop", 5), [
		{ title: "Docs", url: "https://docs.example/bp", highlights: ["one two", "three"] },
		{ title: "https://bare.example", url: "https://bare.example", highlights: [] },
	]);
});

it("reports HTTP failures without the response body", async () => {
	const search = exaCurationSearch("k", async () => new Response("secret body", { status: 401 }));
	await assert.rejects(() => search("q", 1), (error: Error) => error.message === "Exa search API 401");
});
