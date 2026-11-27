/**
 * Pedagogy v2 persistence: the mastery overlay and source-cache adapters
 * (temp directories, no network) and the opt-in settings toggle.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { createMasteryStore, parseMasteryOverlay } from "../src/store/mastery-overlay.ts";
import { createSourceCacheStore } from "../src/store/source-cache.ts";
import { recordReview } from "../src/core/mastery-overlay.ts";
import { emptySourceCache, mergeSources, renderResourcesMarkdown } from "../src/core/source-cache.ts";
import { sanitizeUserSettings } from "../src/core/settings.ts";
import { pedagogyV2Enabled, resolveSettings } from "../src/core/settings-resolution.ts";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-pedagogy-"));
after(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("mastery store", () => {
	it("reads empty, round-trips updates and drops malformed entries", () => {
		const file = path.join(dir, "nested", "mastery-overlay.json");
		const store = createMasteryStore(file);
		assert.deepEqual(store.read(), { version: 1, entries: {} });
		store.update((o) => ({ ...o, entries: { n_a: recordReview(undefined, { grade: 3, creditedTier: "FreeRecall", source: "Practiced", at: new Date("2026-01-01T00:00:00Z") }) } }));
		const back = store.read();
		assert.equal(back.entries.n_a!.fsrs!.stability, 3.7145);
		assert.deepEqual(back.entries.n_a!.sources, ["Practiced"]);
		const parsed = parseMasteryOverlay({ version: 1, entries: { bad: { sources: [] }, odd: { sources: ["Nope"] }, ok: { sources: ["Imported"], fsrs: null, highestRetrievalTier: "Bogus" } } });
		assert.deepEqual(Object.keys(parsed.entries), ["ok"]);
		assert.equal(parsed.entries.ok!.highestRetrievalTier, null);
	});

	it("refuses a newer format and treats corrupt JSON as empty", () => {
		assert.throws(() => parseMasteryOverlay({ version: 2, entries: {} }), /version 2/);
		const file = path.join(dir, "corrupt.json");
		fs.writeFileSync(file, "{not json");
		assert.deepEqual(createMasteryStore(file).read(), { version: 1, entries: {} });
	});
});

describe("source cache store", () => {
	it("writes sources.json + RESOURCES.md per session and deletes the folder", () => {
		const root = path.join(dir, "sources");
		const store = createSourceCacheStore(root);
		assert.deepEqual(store.read("chat_a"), emptySourceCache());
		const { cache } = mergeSources(emptySourceCache(), [{ url: "https://x.example", title: "X", highlights: ["h"], kind: "primary", query: "q" }], new Date("2026-01-01T00:00:00Z"));
		store.write("chat_a", cache, renderResourcesMarkdown(cache));
		assert.deepEqual(store.read("chat_a"), cache);
		assert.match(fs.readFileSync(path.join(root, "chat_a", "RESOURCES.md"), "utf8"), /### s1 — \[X\]/);
		store.delete("chat_a");
		assert.equal(fs.existsSync(path.join(root, "chat_a")), false);
		assert.throws(() => store.write("../escape", cache, ""), /Invalid chat id/);
	});
});

describe("pedagogyV2 setting", () => {
	it("is off by default and only on when explicitly enabled", () => {
		assert.equal(pedagogyV2Enabled(resolveSettings(null)), false);
		assert.equal(pedagogyV2Enabled(resolveSettings(sanitizeUserSettings({ version: 1, agent: { pedagogyV2: { enabled: true } } }))), true);
		assert.equal(pedagogyV2Enabled(resolveSettings(sanitizeUserSettings({ version: 1, agent: { pedagogyV2: { enabled: "yes" } } }))), false);
	});
});
