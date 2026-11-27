/**
 * The FSRS mastery overlay adapter (pedagogy v2, owner 2026-11-27):
 * data/mastery-overlay.json, version-stamped, written atomically. A
 * missing file reads as the empty overlay; malformed entries are dropped
 * on read rather than poisoning planning. Newer versions are refused.
 */

import fs from "node:fs";
import path from "node:path";
import { PATHS } from "../../config.ts";
import type { MasteryEntry, MasteryOverlay } from "../core/contracts.ts";
import { RETRIEVAL_TIERS } from "../core/contracts.ts";
import type { MasteryStore } from "../core/ports.ts";
import { emptyOverlay } from "../core/mastery-overlay.ts";
import { writeFileAtomicSync } from "./atomic-write.ts";

const SOURCES = new Set(["Imported", "Taught", "Practiced"]);

function finite(v: unknown): v is number {
	return typeof v === "number" && Number.isFinite(v);
}

function parseEntry(raw: unknown): MasteryEntry | null {
	if (!raw || typeof raw !== "object") return null;
	const r = raw as Record<string, unknown>;
	const sources = Array.isArray(r.sources) ? r.sources.filter((s): s is MasteryEntry["sources"][number] => typeof s === "string" && SOURCES.has(s)) : [];
	if (sources.length === 0) return null;
	const tier = (RETRIEVAL_TIERS as readonly unknown[]).includes(r.highestRetrievalTier) ? (r.highestRetrievalTier as MasteryEntry["highestRetrievalTier"]) : null;
	let fsrs: MasteryEntry["fsrs"] = null;
	if (r.fsrs && typeof r.fsrs === "object") {
		const f = r.fsrs as Record<string, unknown>;
		if (finite(f.difficulty) && finite(f.stability) && finite(f.retrievability) && typeof f.lastReviewed === "string" && finite(f.reps) && finite(f.lapses)) {
			fsrs = { difficulty: f.difficulty, stability: f.stability, retrievability: f.retrievability, lastReviewed: f.lastReviewed, reps: f.reps, lapses: f.lapses };
		}
	}
	const m = r.misconception as { at?: unknown; note?: unknown } | undefined;
	return {
		fsrs,
		highestRetrievalTier: tier,
		sources,
		...(m && typeof m.at === "string" ? { misconception: { at: m.at, ...(typeof m.note === "string" ? { note: m.note } : {}) } } : {}),
	};
}

export function parseMasteryOverlay(raw: unknown): MasteryOverlay {
	if (!raw || typeof raw !== "object") return emptyOverlay();
	const r = raw as { version?: unknown; entries?: unknown };
	if (typeof r.version === "number" && r.version > 1) throw new Error(`mastery-overlay.json is version ${r.version}; this build reads version 1`);
	const entries: Record<string, MasteryEntry> = {};
	if (r.entries && typeof r.entries === "object") {
		for (const [id, value] of Object.entries(r.entries as Record<string, unknown>)) {
			const entry = parseEntry(value);
			if (entry) entries[id] = entry;
		}
	}
	return { version: 1, entries };
}

function read(file: string): MasteryOverlay {
	let text: string;
	try { text = fs.readFileSync(file, "utf8"); }
	catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return emptyOverlay();
		throw error;
	}
	try { return parseMasteryOverlay(JSON.parse(text)); }
	catch (error) {
		if (error instanceof SyntaxError) return emptyOverlay();
		throw error;
	}
}

/** Build an adapter over one file (tests pass a temp path). */
export function createMasteryStore(file: string = PATHS.masteryOverlay): MasteryStore {
	return {
		read: () => read(file),
		update(fn) {
			const next = parseMasteryOverlay(fn(read(file)));
			fs.mkdirSync(path.dirname(file), { recursive: true });
			writeFileAtomicSync(file, JSON.stringify(next, null, "\t") + "\n");
			return next;
		},
	};
}

export const masteryStore: MasteryStore = createMasteryStore();
