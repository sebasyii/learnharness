/**
 * Source-citation markers in teacher prose (pedagogy v2, owner Q5):
 *   `[src:s1,s3]`  — the preceding claim is grounded in curated sources
 *   `[unverified]` — the preceding claim comes from model memory
 * Unmarked prose (motivation, transitions, questions) carries neither.
 * The wire keeps markers verbatim; the UI renders chips/badges from the
 * parse below. Pure and browser-safe.
 */

export type ClaimSegment =
	| { type: "text"; text: string }
	| { type: "cite"; sourceIds: string[] }
	| { type: "unverified" };

const MARKER = /\[(?:src:\s*(s\d+(?:\s*,\s*s\d+)*)|unverified)\]/gi;

/** True when the text carries any source marker. */
export function hasClaimMarkers(text: string): boolean {
	MARKER.lastIndex = 0;
	return MARKER.test(text);
}

/** Split prose into text runs and markers, in order. */
export function parseClaimMarkers(text: string): ClaimSegment[] {
	const out: ClaimSegment[] = [];
	let last = 0;
	MARKER.lastIndex = 0;
	for (let m = MARKER.exec(text); m !== null; m = MARKER.exec(text)) {
		if (m.index > last) out.push({ type: "text", text: text.slice(last, m.index) });
		out.push(m[1] ? { type: "cite", sourceIds: m[1].split(",").map((s) => s.trim().toLowerCase()) } : { type: "unverified" });
		last = m.index + m[0].length;
	}
	if (last < text.length) out.push({ type: "text", text: text.slice(last) });
	return out;
}

/** Every source id cited in the text, first-seen order. */
export function citedSourceIds(text: string): string[] {
	const ids: string[] = [];
	for (const seg of parseClaimMarkers(text)) if (seg.type === "cite") for (const id of seg.sourceIds) if (!ids.includes(id)) ids.push(id);
	return ids;
}

/** Rewrite markers into inline markdown links the transcript renderer
 *  turns into chips (`lh-source:` scheme), keeping all other text intact. */
export function claimMarkersToLinks(text: string): string {
	return parseClaimMarkers(text)
		.map((seg) => (seg.type === "text" ? seg.text : seg.type === "unverified" ? "[Unverified](lh-source:unverified)" : seg.sourceIds.map((id) => `[${id}](lh-source:${id})`).join(" ")))
		.join("");
}
