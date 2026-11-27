/**
 * Curated-source cache adapter (pedagogy v2, owner 2026-11-27):
 * data/sources/<chatId>/sources.json + RESOURCES.md. Missing or corrupt
 * files read as an empty cache (curation is never load-bearing).
 */

import fs from "node:fs";
import path from "node:path";
import { PATHS } from "../../config.ts";
import type { SourceCache, SourceRecord } from "../core/contracts.ts";
import type { SourceCacheStore } from "../core/ports.ts";
import { emptySourceCache } from "../core/source-cache.ts";
import { writeFileAtomicSync } from "./atomic-write.ts";

const SAFE_ID = /^[A-Za-z0-9_-]+$/;

function dirFor(root: string, chatId: string): string {
	if (!SAFE_ID.test(chatId)) throw new Error(`Invalid chat id: ${chatId}`);
	return path.join(root, chatId);
}

function parseRecord(raw: unknown): SourceRecord | null {
	if (!raw || typeof raw !== "object") return null;
	const r = raw as Record<string, unknown>;
	if (typeof r.id !== "string" || typeof r.url !== "string" || typeof r.title !== "string" || typeof r.query !== "string" || typeof r.fetchedAt !== "string") return null;
	if (r.kind !== "primary" && r.kind !== "pitfall") return null;
	const highlights = Array.isArray(r.highlights) ? r.highlights.filter((h): h is string => typeof h === "string") : [];
	return { id: r.id, url: r.url, title: r.title, highlights, kind: r.kind, query: r.query, fetchedAt: r.fetchedAt };
}

export function createSourceCacheStore(root: string = PATHS.sources): SourceCacheStore {
	return {
		read(chatId) {
			try {
				const raw = JSON.parse(fs.readFileSync(path.join(dirFor(root, chatId), "sources.json"), "utf8")) as { sources?: unknown };
				const sources = Array.isArray(raw.sources) ? raw.sources.map(parseRecord).filter((s): s is SourceRecord => s !== null) : [];
				return { version: 1, sources } satisfies SourceCache;
			} catch {
				return emptySourceCache();
			}
		},
		write(chatId, cache, resourcesMarkdown) {
			const dir = dirFor(root, chatId);
			fs.mkdirSync(dir, { recursive: true });
			writeFileAtomicSync(path.join(dir, "sources.json"), JSON.stringify(cache, null, "\t") + "\n");
			writeFileAtomicSync(path.join(dir, "RESOURCES.md"), resourcesMarkdown.endsWith("\n") ? resourcesMarkdown : resourcesMarkdown + "\n");
		},
		delete(chatId) {
			if (!SAFE_ID.test(chatId)) return;
			fs.rmSync(path.join(root, chatId), { recursive: true, force: true });
		},
	};
}

export const sourceCacheStore: SourceCacheStore = createSourceCacheStore();
