# Spec: the working branch for an item (`src/loop/branch.ts`)

Source of intent: TJ-1689 and the "A branch per cycle" section of
`specs/recurring-issues.spec.md`. Written from those, not from the module body.

## What this is for

Every run needs a git branch to work on, derived from the item so that a retry
of the same item lands on the same branch and the publisher's force-push
recovery can take over. A recurring item breaks that assumption: it runs the
same item over and over, and reusing one branch across cycles collides with the
PR the previous cycle left open. So the name also carries the cycle, when there
is one.

# branchName
> Build the working git branch for a work item, optionally tagged with the cycle a recurring item is currently in.

## Acceptance criteria
- Returns `<prefix>/<id>-<slug(title)>`, with the id lowercased.
- When the title slugs to nothing (empty, or all punctuation), returns `<prefix>/<id>` with no trailing hyphen.
- When a cycle tag is supplied it is appended to the end of the branch name, separated by a hyphen.
- Passing no cycle produces exactly the name the function produced before the cycle parameter existed: omitting the argument and passing `undefined` must give the same result. A non-recurring item is unaffected by this parameter.
- Two different cycle tags for the same prefix, id and title must produce two different branch names. This is the point of the parameter: a recurring item's next cycle must not land on the branch whose previous cycle still has an open PR.
- The same cycle tag for the same prefix, id and title must produce the same branch name, so every attempt at one cycle, retries included, shares one branch.

## Must
- Lowercase the id, whatever case it arrives in.
- Be deterministic: the same arguments always give the same result.
- Treat an empty-string cycle as no cycle at all.

## Must not
- End the returned branch name with a hyphen.
- Drop or alter the prefix, the id, or the title slug when a cycle is supplied.
