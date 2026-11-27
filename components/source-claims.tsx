"use client";

import { createContext, useContext, type ComponentProps } from "react";
import type { Element, ElementContent, Root, RootContent } from "hast";
import { parseClaimMarkers, type SourceRecord } from "@/src/core";

/**
 * SOURCE CLAIMS (pedagogy v2, owner Q5): teacher prose ends factual claims
 * with `[src:s1,s3]` (grounded in curated sources) or `[unverified]` (model
 * memory). This rehype step — placed after sanitize/harden like the
 * punctuation glue — turns those markers into `sup.lh-claim` elements; the
 * `sup` override renders source chips (title + link) and the Unverified
 * badge. Code and math are never touched. Text without markers is
 * returned unchanged.
 */

export const CLAIM_CLASS = "lh-claim";

const SKIP = new Set(["code", "pre", "a"]);

function rewrite(parent: Root | Element): void {
	const out: ElementContent[] = [];
	let changed = false;
	for (const node of parent.children as Array<RootContent | ElementContent>) {
		if (node.type === "element") {
			if (!SKIP.has(node.tagName)) rewrite(node);
			out.push(node);
			continue;
		}
		if (node.type !== "text") {
			out.push(node as ElementContent);
			continue;
		}
		const segments = parseClaimMarkers(node.value);
		if (segments.length === 1 && segments[0]!.type === "text") {
			out.push(node);
			continue;
		}
		changed = true;
		for (const seg of segments) {
			if (seg.type === "text") out.push({ type: "text", value: seg.text });
			else out.push({
				type: "element",
				tagName: "sup",
				properties: { className: [CLAIM_CLASS], dataClaim: seg.type === "cite" ? seg.sourceIds.join(",") : "unverified" },
				children: [{ type: "text", value: seg.type === "cite" ? seg.sourceIds.join(",") : "unverified" }],
			});
		}
	}
	if (changed) (parent as Element).children = out;
}

export function rehypeSourceClaims() {
	return (tree: Root) => rewrite(tree);
}

/** The session's curated sources (empty outside pedagogy v2 sessions). */
export const SourceClaimsContext = createContext<readonly SourceRecord[]>([]);

/** The `sup` override: claim chips/badges; any other sup passes through. */
export function MarkdownSup(props: ComponentProps<"sup"> & { node?: unknown; "data-claim"?: string }) {
	const { node: _node, children, className, ...rest } = props;
	const sources = useContext(SourceClaimsContext);
	const claim = (rest as Record<string, unknown>)["data-claim"];
	if (typeof claim !== "string" || !String(className ?? "").includes(CLAIM_CLASS)) {
		return <sup className={className} {...rest}>{children}</sup>;
	}
	if (claim === "unverified") {
		return (
			<sup data-testid="claim-unverified" title="From the tutor's own memory — not checked against a curated source." className="ml-0.5 rounded border border-amber-500/50 px-1 align-super text-[0.65em] font-medium text-amber-700 dark:text-amber-300">
				Unverified
			</sup>
		);
	}
	const ids = claim.split(",");
	return (
		<sup data-testid="claim-cite" className="ml-0.5 inline-flex gap-0.5 align-super text-[0.65em]">
			{ids.map((id) => {
				const source = sources.find((s) => s.id === id);
				return source ? (
					<a key={id} href={source.url} target="_blank" rel="noreferrer noopener" title={source.title} className="rounded border border-border px-1 text-muted-foreground no-underline hover:text-foreground">
						{id}
					</a>
				) : (
					<span key={id} title="Unknown source id" className="rounded border border-border px-1 text-muted-foreground">{id}</span>
				);
			})}
		</sup>
	);
}
