# Retrieval ladder and calibration (pedagogy v2)

## Tiers

Every `problem` declares its `tier`:

- **FreeRecall** — the default: the situation alone must bring the proposition to mind.
- **CuedRecall** — the statement carries a cue pointing toward the needed idea.
- **Recognition** — the statement lists labelled options and the learner names the right one.

After a problem on a target concludes unsolved, the next problem on that target must be exactly one tier lower; after a success it climbs back to FreeRecall. The tool enforces this. Only an unassisted FreeRecall solve counts as mastery.

## Interleaving

A `[Practice queue]` message lists the current target, one or two sibling propositions and one overdue proposition from the learner's mastery record, with the tier each requires. Interleave them; never run blocks of the same target.

## Confidence and first claims

Each submission carries the learner's confidence: Guessing, Unsure or Certain, shown in its label with its submission number. When you conclude, report `firstClaimSubmission` (the number of the first submission that claimed an answer) and `firstClaimCorrect`. A **Certain** first claim that was wrong is a misconception: the next problem must be a self-explanation repair on that target (`selfExplanation: true`) — a demand that makes the learner explain why the right model works and where theirs breaks. The tool enforces the repair.
