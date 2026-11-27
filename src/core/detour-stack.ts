/**
 * The deterministic DetourStack (pedagogy v2, owner 2026-11-27).
 *
 * Teaching: while teaching B, a missing prerequisite X surfaces → push
 * {resume: B, node: X}; teaching is locked to X until a `check` tagged X,
 * posed after the push, was answered correctly (the caller supplies that
 * evidence); then pop and resume B. Detours nest: a new frame's `resume`
 * must be the current top's node.
 *
 * Practice: a confident miss pushes {kind: self-explanation, target}; the
 * next problem must be a self-explanation demand on that target, and the
 * frame pops when such a problem concludes solved.
 *
 * Pure: every op returns a new stack; invalid ops throw DetourError with
 * an agent-readable message (it flows back as a tool error).
 */

import type { DetourFrame, PrerequisiteDetour, SelfExplanationDetour } from "./contracts/pedagogy.ts";

export const MAX_DETOUR_DEPTH = 8;

export class DetourError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "DetourError";
	}
}

export function topDetour(stack: readonly DetourFrame[] | undefined): DetourFrame | null {
	return stack && stack.length > 0 ? stack[stack.length - 1]! : null;
}

/** The plan node teach questions must target while a detour is open. */
export function detourNodeLock(stack: readonly DetourFrame[] | undefined): string | null {
	const top = topDetour(stack);
	return top?.kind === "prerequisite" ? top.node : null;
}

/** The proposition the next practice problem must repair, if any. */
export function repairTarget(stack: readonly DetourFrame[] | undefined): string | null {
	const top = topDetour(stack);
	return top?.kind === "self-explanation" ? top.target : null;
}

export function pushPrerequisite(stack: readonly DetourFrame[] | undefined, frame: PrerequisiteDetour): DetourFrame[] {
	const current = [...(stack ?? [])];
	if (frame.node === frame.resume) throw new DetourError(`A detour cannot insert "${frame.node}" as its own prerequisite.`);
	if (current.length >= MAX_DETOUR_DEPTH) throw new DetourError(`Detours are nested ${current.length} deep — finish the open ones before starting another.`);
	if (current.some((f) => f.kind === "prerequisite" && (f.node === frame.node || f.resume === frame.node)))
		throw new DetourError(`"${frame.node}" is already on the detour stack.`);
	const lock = detourNodeLock(current);
	if (lock !== null && frame.resume !== lock)
		throw new DetourError(`A detour is open on "${lock}"; a nested detour must pause "${lock}", not "${frame.resume}".`);
	return [...current, frame];
}

/** Pop the top prerequisite frame once its node is verified. */
export function popPrerequisite(stack: readonly DetourFrame[] | undefined, verified: boolean): { stack: DetourFrame[]; frame: PrerequisiteDetour } {
	const top = topDetour(stack);
	if (top?.kind !== "prerequisite") throw new DetourError("No teaching detour is open.");
	if (!verified)
		throw new DetourError(`"${top.node}" is not verified yet — pose a check tagged "${top.node}" and get a correct answer before ending the detour.`);
	return { stack: stack!.slice(0, -1), frame: top };
}

export function pushSelfExplanation(stack: readonly DetourFrame[] | undefined, frame: SelfExplanationDetour): DetourFrame[] {
	const current = [...(stack ?? [])];
	if (current.some((f) => f.kind === "self-explanation" && f.target === frame.target)) return current; // one repair per target
	if (current.length >= MAX_DETOUR_DEPTH) throw new DetourError("Too many open repairs.");
	return [...current, frame];
}

/** Pop the repair frame for `target` once a self-explanation problem on it
 *  concluded solved. Returns the stack unchanged when nothing matches. */
export function resolveSelfExplanation(stack: readonly DetourFrame[] | undefined, target: string): DetourFrame[] {
	const current = [...(stack ?? [])];
	const index = current.findIndex((f) => f.kind === "self-explanation" && f.target === target);
	if (index < 0) return current;
	current.splice(index, 1);
	return current;
}
