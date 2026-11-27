/**
 * Curated sources (pedagogy v2, owner 2026-11-27): per-session cache logic,
 * the human-readable RESOURCES.md, and the per-node highlight selection the
 * teacher receives. Pure — the store adapter owns the files.
 *
 * Ids are session-local and stable: s1, s2, … in first-seen order; a URL
 * seen again refreshes its entry (same id). A query whose results are all
 * younger than the TTL (7 days) is served from the cache.
 */

import { SOURCE_TTL_MS, type SourceCache, type SourceKind, type SourceRecord } from "./contracts/pedagogy.ts";

export interface IncomingSource {
	url: string;
	title: string;
	highlights: string[];
	kind: SourceKind;
	query: string;
}

export function emptySourceCache(): SourceCache {
	return { version: 1, sources: [] };
}

export function isFresh(record: Pick<SourceRecord, "fetchedAt">, now: Date, ttlMs = SOURCE_TTL_MS): boolean {
	const t = Date.parse(record.fetchedAt);
	return Number.isFinite(t) && now.getTime() - t < ttlMs;
}

export function normalizeQuery(query: string): string {
	return query.trim().replace(/\s+/g, " ").toLowerCase();
}

/** Fresh cached results for a query, or null when it must be searched. */
export function cachedQueryResults(cache: SourceCache, query: string, now: Date, ttlMs = SOURCE_TTL_MS): SourceRecord[] | null {
	const q = normalizeQuery(query);
	const hits = cache.sources.filter((s) => normalizeQuery(s.query) === q);
	if (hits.length === 0 || !hits.every((s) => isFresh(s, now, ttlMs))) return null;
	return hits;
}

function nextId(sources: readonly SourceRecord[]): number {
	let max = 0;
	for (const s of sources) {
		const n = /^s(\d+)$/.exec(s.id);
		if (n) max = Math.max(max, Number(n[1]));
	}
	return max + 1;
}

/** Merge search results into the cache: dedupe by URL, keep ids stable. */
export function mergeSources(cache: SourceCache, incoming: readonly IncomingSource[], now: Date): { cache: SourceCache; ids: string[] } {
	const sources = cache.sources.map((s) => ({ ...s, highlights: [...s.highlights] }));
	const ids: string[] = [];
	let counter = nextId(sources);
	for (const item of incoming) {
		const highlights = [...new Set(item.highlights.map((h) => h.replace(/\s+/g, " ").trim()).filter(Boolean))];
		const existing = sources.find((s) => s.url === item.url);
		if (existing) {
			existing.title = item.title || existing.title;
			existing.highlights = highlights.length > 0 ? highlights : existing.highlights;
			existing.kind = item.kind;
			existing.query = item.query;
			existing.fetchedAt = now.toISOString();
			if (!ids.includes(existing.id)) ids.push(existing.id);
			continue;
		}
		const record: SourceRecord = { id: `s${counter++}`, url: item.url, title: item.title || item.url, highlights, kind: item.kind, query: item.query, fetchedAt: now.toISOString() };
		sources.push(record);
		ids.push(record.id);
	}
	return { cache: { version: 1, sources }, ids };
}

/** The sources a node cites, in the node's order (unknown ids skipped). */
export function sourcesForNode(cache: SourceCache, sourceIds: readonly string[]): SourceRecord[] {
	const byId = new Map(cache.sources.map((s) => [s.id, s]));
	return sourceIds.map((id) => byId.get(id)).filter((s): s is SourceRecord => s !== undefined);
}

/** The model-facing highlights for one plan node (the node-sources marker). */
export function formatNodeSources(node: { id: string; title: string }, sources: readonly SourceRecord[], maxHighlights = 3): string {
	if (sources.length === 0) {
		return `[Sources for "${node.title}" (${node.id})] — no curated source covers this node. Mark factual claims [unverified].`;
	}
	const lines = [`[Sources for "${node.title}" (${node.id})] — cite with [src:<id>]; mark claims from memory [unverified].`, ""];
	for (const s of sources) {
		lines.push(`${s.id} — ${s.title} (${s.kind === "pitfall" ? "pitfall / contrast" : "primary"}) <${s.url}>`);
		for (const h of s.highlights.slice(0, maxHighlights)) lines.push(`  > ${h}`);
	}
	return lines.join("\n");
}

/** RESOURCES.md — the learner-readable reading list. */
export function renderResourcesMarkdown(cache: SourceCache, heading = "Resources"): string {
	const section = (kind: SourceKind, title: string): string[] => {
		const list = cache.sources.filter((s) => s.kind === kind);
		if (list.length === 0) return [];
		const out = [`## ${title}`, ""];
		for (const s of list) {
			out.push(`### ${s.id} — [${s.title.replace(/[[\]]/g, "")}](${s.url})`, "", `*Found by:* ${s.query} · *fetched* ${s.fetchedAt}`, "");
			for (const h of s.highlights) out.push(`> ${h}`, "");
		}
		return out;
	};
	const body = [...section("primary", "Primary sources"), ...section("pitfall", "Pitfalls and contrasting cases")];
	return [`# ${heading}`, "", ...(body.length > 0 ? body : ["No sources were curated for this session.", ""])].join("\n");
}
